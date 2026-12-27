from __future__ import annotations

from collections import Counter
import hashlib
import io
import json
import logging
import re
import shutil
from typing import List, Optional
import uuid

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, UploadFile
from pydantic import BaseModel
from sqlmodel import Session, select
from starlette.concurrency import run_in_threadpool

from ..auth import assert_venue_write_access, decode_token, require_admin, validate_media_upload
from ..config import DATA_DIR, MEDIA_DIR
from ..db import get_session
from ..models import Building, Closure, Edge, Floor, LocalizeLog, Node, Person, Photo, User, Venue
from ..services.routing import (
    compute_multistop_route,
    compute_nearest_facility_route,
    compute_venue_route,
)
from ..services.search import search_venue
from ..services.vision.embedder import embedder_service
from ..services.vision.localizer import localize_photo_isolated
from ..services.vision.ocr import ocr_service
from ..services.vision.privacy import has_face_blur, save_clean_image_with_metrics
from ..services.vision.quality import (
    check_navigation_applicability,
    pick_best_display_photo,
)

router = APIRouter()

CATEGORY_LABELS = {
    "emergency": "Emergency & Trauma",
    "department": "Clinical Departments",
    "diagnostics": "Lab & Imaging",
    "pharmacy": "Pharmacy & Billing",
    "ward": "Wards & Cabins",
    "amenities": "Cafeteria & Washrooms",
    "transit": "Lifts, Stairs & Entrances",
    "academic": "Classrooms & Labs",
    "hostel": "Hostel & Dining",
    "administration": "Offices & Helpdesks",
    "retail": "Shops & Services",
}

AVATAR_PALETTE = [
    "#0ea5e9", "#6366f1", "#10b981", "#f59e0b", "#ec4899", "#8b5cf6", "#14b8a6", "#f43f5e"
]


def _avatar_color(seed: str) -> str:
    idx = int(hashlib.md5(seed.encode()).hexdigest()[:6], 16) % len(AVATAR_PALETTE)
    return AVATAR_PALETTE[idx]


def get_venue_or_404(session: Session, slug: str) -> Venue:
    venue = session.exec(select(Venue).where(Venue.slug == slug)).first()
    if not venue:
        raise HTTPException(status_code=404, detail=f"Venue '{slug}' not found")
    return venue


def serialize_venue_summary(session: Session, v: Venue) -> dict:
    b_cnt = len(session.exec(select(Building).where(Building.venue_id == v.id)).all())
    floors = session.exec(select(Floor).where(Floor.venue_id == v.id)).all()
    f_cnt = len({fl.level for fl in floors}) if floors else 0
    nodes = session.exec(select(Node).where(Node.venue_id == v.id)).all()
    p_cnt = sum(1 for n in nodes if n.is_place)
    people_cnt = len(session.exec(select(Person).where(Person.venue_id == v.id)).all())
    photos = session.exec(select(Photo).where(Photo.venue_id == v.id)).all()

    cover_url: Optional[str] = f"/media/{v.cover_path}" if v.cover_path else None
    if not cover_url and photos:
        node_map = {n.id: n for n in nodes}
        ent_photos = [p for p in photos if v.entrance_node_id and p.node_id == v.entrance_node_id]
        if ent_photos and v.entrance_node_id in node_map:
            best_cover = pick_best_display_photo(node_map[v.entrance_node_id], ent_photos)
        else:
            ranked_all = sorted(
                photos,
                key=lambda p: (
                    1 if (p.ocr_text or "").strip() else 0,
                    1 if (p.node_id in node_map and node_map[p.node_id].is_place) else 0,
                    float(p.quality or 0.0),
                ),
                reverse=True,
            )
            best_cover = ranked_all[0] if ranked_all else None
        if best_cover is not None:
            thumb = best_cover.thumbnail_path if (best_cover.media_type == "video" and best_cover.thumbnail_path) else best_cover.path
            cover_url = f"/media/{thumb}"

    return {
        "id": v.id,
        "slug": v.slug,
        "name": v.name,
        "type": v.type,
        "city": v.city,
        "tagline": v.tagline,
        "accent": v.accent,
        "cover_url": cover_url,
        "owner_name": v.owner_name or "Navigator Core Team",
        "stats": {
            "buildings": b_cnt,
            "floors": f_cnt,
            "places": p_cnt,
            "people": people_cnt,
            "photos": len(photos),
        },
    }


def serialize_person(p: Person, node_map: dict[str, Node], buildings: dict[str, str]) -> dict:
    home_n = node_map.get(p.node_id)
    target_id = p.moved_to_node_id if (p.status == "moved" and p.moved_to_node_id in node_map) else p.node_id
    return {
        "id": p.id,
        "name": p.name,
        "role": p.role,
        "title": p.title,
        "department": p.department,
        "node_id": p.node_id,
        "node_name": home_n.name if home_n else p.node_id,
        "level": home_n.level if home_n else 0,
        "building_name": buildings.get(home_n.building_id, "") if home_n else "",
        "schedule": p.schedule,
        "status": p.status,
        "status_note": p.status_note,
        "target_node_id": target_id,
        "avatar_color": _avatar_color(p.name),
    }


@router.get("/health")
def health(session: Session = Depends(get_session)):
    venues = session.exec(select(Venue)).all()
    return {
        "status": "ok",
        "embedder": embedder_service.name,
        "ocr": ocr_service.name,
        "face_blur": has_face_blur(),
        "venues": len(venues),
    }


@router.get("/venues")
def list_venues(q: str = Query(default=""), session: Session = Depends(get_session)):
    venues = list(session.exec(select(Venue)).all())
    venues.sort(key=lambda v: (0 if v.owner_id else 1, -int(v.created_at.timestamp()) if getattr(v, "created_at", None) else 0))
    q_low = q.strip().lower()
    out = []
    for v in venues:
        if q_low and q_low not in f"{v.name} {v.city} {v.type} {v.tagline} {v.owner_name}".lower():
            continue
        out.append(serialize_venue_summary(session, v))
    return out


@router.get("/venues/{slug}")
def venue_detail(slug: str, session: Session = Depends(get_session)):
    v = get_venue_or_404(session, slug)
    summary = serialize_venue_summary(session, v)
    buildings = session.exec(select(Building).where(Building.venue_id == v.id)).all()
    floors = session.exec(select(Floor).where(Floor.venue_id == v.id)).all()
    nodes = session.exec(select(Node).where(Node.venue_id == v.id)).all()

    b_out = []
    for b in buildings:
        b_floors = sorted([f for f in floors if f.building_id == b.id], key=lambda fl: fl.level)
        b_out.append({
            "id": b.id,
            "name": b.name,
            "x": b.x,
            "y": b.y,
            "w": b.w,
            "d": b.d,
            "floors": [
                {
                    "id": fl.id,
                    "level": fl.level,
                    "name": fl.name,
                    "blueprint_url": f"/media/{fl.blueprint_path}" if getattr(fl, "blueprint_path", None) else None,
                }
                for fl in b_floors
            ],
        })

    cat_counts = Counter(n.category for n in nodes if n.is_place and n.category)
    cats = [
        {"key": k, "label": CATEGORY_LABELS.get(k, k.replace("_", " ").title()), "count": cnt}
        for k, cnt in cat_counts.most_common()
    ]

    return {
        **summary,
        "description": v.description,
        "buildings": b_out,
        "categories": cats,
        "emergency_node_id": v.emergency_node_id,
        "entrance_node_id": v.entrance_node_id,
    }


@router.get("/venues/{slug}/graph")
def venue_graph(slug: str, session: Session = Depends(get_session)):
    v = get_venue_or_404(session, slug)
    buildings = {b.id: b.name for b in session.exec(select(Building).where(Building.venue_id == v.id)).all()}
    floors = {f.id: f.name for f in session.exec(select(Floor).where(Floor.venue_id == v.id)).all()}
    nodes = session.exec(select(Node).where(Node.venue_id == v.id)).all()
    edges = session.exec(select(Edge).where(Edge.venue_id == v.id)).all()
    closures = {c.edge_id for c in session.exec(select(Closure).where(Closure.venue_id == v.id)).all()}
    photos = session.exec(select(Photo).where(Photo.venue_id == v.id)).all()

    photos_by_node: dict[str, list[Photo]] = {}
    for p in photos:
        photos_by_node.setdefault(p.node_id, []).append(p)

    photo_counts = Counter(p.node_id for p in photos)
    best_photo: dict[str, str] = {}
    best_media: dict[str, dict] = {}
    for n in nodes:
        p = pick_best_display_photo(n, photos_by_node.get(n.id, []))
        if p is not None:
            thumb = p.thumbnail_path if (p.media_type == "video" and p.thumbnail_path) else p.path
            best_photo[n.id] = f"/media/{thumb}"
            best_media[n.id] = {
                "media_type": p.media_type or "photo",
                "video_url": f"/media/{p.path}" if p.media_type == "video" else None,
                "duration_s": p.duration_s,
            }

    return {
        "nodes": [
            {
                "id": n.id,
                "name": n.name,
                "kind": n.kind,
                "category": n.category,
                "building_id": n.building_id,
                "building_name": buildings.get(n.building_id, ""),
                "floor_id": n.floor_id,
                "level": n.level,
                "floor_name": floors.get(n.floor_id, f"Floor {n.level}"),
                "x": n.x,
                "y": n.y,
                "keywords": n.keywords,
                "is_place": n.is_place,
                "photo_url": best_photo.get(n.id),
                "photo_count": photo_counts.get(n.id, 0),
                "media_type": best_media.get(n.id, {}).get("media_type", "photo"),
                "video_url": best_media.get(n.id, {}).get("video_url"),
                "duration_s": best_media.get(n.id, {}).get("duration_s"),
            }
            for n in nodes
        ],
        "edges": [
            {
                "id": e.id,
                "source": e.source,
                "target": e.target,
                "distance": e.distance,
                "kind": e.kind,
                "accessible": e.accessible,
                "stretcher_ok": bool(getattr(e, "stretcher_ok", True)),
                "closed": e.id in closures,
            }
            for e in edges
        ],
    }


@router.get("/venues/{slug}/people")
def venue_people(slug: str, q: str = Query(default=""), session: Session = Depends(get_session)):
    v = get_venue_or_404(session, slug)
    people = session.exec(select(Person).where(Person.venue_id == v.id)).all()
    node_map = {n.id: n for n in session.exec(select(Node).where(Node.venue_id == v.id)).all()}
    buildings = {b.id: b.name for b in session.exec(select(Building).where(Building.venue_id == v.id)).all()}
    q_low = q.strip().lower()

    out = []
    for p in people:
        if q_low and q_low not in f"{p.name} {p.title} {p.department} {p.role} {p.keywords}".lower():
            continue
        out.append(serialize_person(p, node_map, buildings))
    return out


@router.get("/venues/{slug}/sample-queries")
def venue_sample_queries(slug: str, session: Session = Depends(get_session)):
    v = get_venue_or_404(session, slug)
    manifest_file = MEDIA_DIR / f"venues/{v.slug}/sample_queries/manifest.json"
    if manifest_file.exists():
        return json.loads(manifest_file.read_text(encoding="utf-8"))

    # Dynamically provide up to 6 diverse room/landmark test photos for venues without a static manifest
    photos = session.exec(select(Photo).where(Photo.venue_id == v.id)).all()
    if not photos:
        return []
    nodes = {n.id: n for n in session.exec(select(Node).where(Node.venue_id == v.id)).all()}
    floors = {f.id: f.name for f in session.exec(select(Floor).where(Floor.venue_id == v.id)).all()}

    def _priority(p: Photo) -> tuple[int, float]:
        n = nodes.get(p.node_id)
        has_ocr = 1 if (p.ocr_text or "").strip() else 0
        is_room = 1 if (n and n.is_place and any(ch.isdigit() for ch in n.name)) else 0
        return (is_room * 2 + has_ocr, p.quality)

    picked: list[dict] = []
    seen_nodes: set[str] = set()
    for p in sorted(photos, key=_priority, reverse=True):
        if p.node_id in seen_nodes:
            continue
        node = nodes.get(p.node_id)
        if not node or not node.is_place:
            continue
        seen_nodes.add(p.node_id)
        fl_label = floors.get(node.floor_id, f"Floor {node.level}")
        ocr_hint = (p.ocr_text or "").strip()
        picked.append({
            "id": p.id,
            "label": node.name,
            "hint": f"{fl_label}{f' · OCR: {ocr_hint[:24]}' if ocr_hint else ''}",
            "photo_url": f"/media/{p.path}",
        })
        if len(picked) >= 6:
            break
    return picked


@router.get("/venues/{slug}/search")
def venue_search(
    slug: str,
    q: str = Query(default=""),
    from_node: Optional[str] = Query(default=None, alias="from"),
    session: Session = Depends(get_session),
):
    v = get_venue_or_404(session, slug)
    return search_venue(session, v, q=q, from_node=from_node)


@router.post("/venues/{slug}/localize")
async def venue_localize(
    slug: str,
    file: UploadFile = File(...),
    level: Optional[int] = Form(default=None),
    prior_node_id: Optional[str] = Form(default=None),
    session: Session = Depends(get_session),
):
    v = get_venue_or_404(session, slug)
    raw = await file.read()
    validate_media_upload(raw, allow_video=False, max_bytes=15 * 1024 * 1024)
    try:
        return await run_in_threadpool(
            localize_photo_isolated,
            v.id,
            raw,
            level,
            prior_node_id,
        )
    except Exception as exc:  # noqa: BLE001
        logging.warning("Localization processing failed for venue %s: %s", slug, exc)
        raise HTTPException(
            status_code=400,
            detail="Could not process uploaded image. Ensure it is a valid, uncorrupted photo.",
        ) from exc


_SAFE_OWNER_KEY_RE = re.compile(r"^[A-Za-z0-9_-]{16,128}$")


def _verify_studio_jwt_or_owner_key(
    authorization: str,
    owner_key: str,
    session: Session,
) -> str:
    if authorization.lower().startswith("bearer "):
        tok = authorization.split(" ", 1)[1].strip()
        if "." in tok:
            payload = decode_token(tok)
            user = session.exec(select(User).where(User.id == payload["sub"])).first()
            if not user or user.role not in ("admin", "uploader", "staff"):
                raise HTTPException(status_code=403, detail="Studio access required.")
            if int(payload.get("tv", 1)) != int(user.token_version or 1):
                raise HTTPException(status_code=401, detail="Session was revoked. Please sign in again.")
            return f"user:{user.id}"

    if _SAFE_OWNER_KEY_RE.match(owner_key):
        return "vault-owner"

    raise HTTPException(status_code=401, detail="Authentication required.")


@router.post("/blueprint/detect-rooms")
async def detect_blueprint_rooms(
    file: UploadFile = File(...),
    authorization: str = Header(default=""),
    x_venue_owner_key: Optional[str] = Header(default=None, alias="X-Venue-Owner-Key"),
    session: Session = Depends(get_session),
):
    """
    Authenticated architectural floorplan OCR scanner.
    Reads room numbers, labs, washrooms, lifts, stairs, and corridor labels off an uploaded
    floorplan image and returns normalized (nx, ny) coordinates + suggested node kind/category.
    """
    from PIL import Image, ImageOps

    actor = _verify_studio_jwt_or_owner_key(authorization, (x_venue_owner_key or "").strip(), session)
    raw = await file.read()
    validate_media_upload(raw, allow_video=False, max_bytes=15 * 1024 * 1024)

    def _run_scan() -> dict:
        with Image.open(io.BytesIO(raw)) as im:
            if im.width * im.height > 25_000_000:
                raise ValueError("Image dimensions exceed 25MP limit.")
            im = ImageOps.exif_transpose(im)
            labels, width, height = ocr_service.extract_blueprint_labels(im)
        return {
            "ok": True,
            "engine": ocr_service.name or "unavailable",
            "width": width,
            "height": height,
            "labels": labels,
        }

    try:
        return await run_in_threadpool(_run_scan)
    except Exception as exc:  # noqa: BLE001
        logging.warning("Blueprint scan failed for %s: %s", actor, exc)
        raise HTTPException(
            status_code=400,
            detail="Could not process uploaded image. Ensure it is a valid, uncorrupted photo.",
        ) from exc


@router.post("/ocr/read-sign")
async def read_door_or_corridor_sign(
    file: UploadFile = File(...),
):
    """
    Fast RapidOCR PP-OCRv4 signboard & room-number reader for walkthrough video frames
    and visitor 'Locate Me' camera snaps.
    """
    from PIL import Image, ImageOps

    raw = await file.read()
    validate_media_upload(raw, allow_video=False, max_bytes=10 * 1024 * 1024)

    def _run_read() -> dict:
        with Image.open(io.BytesIO(raw)) as im:
            if im.width * im.height > 25_000_000:
                raise ValueError("Image dimensions exceed 25MP limit.")
            im = ImageOps.exif_transpose(im)
            tokens, boxes = ocr_service.extract_boxes(im)
        return {
            "ok": True,
            "engine": ocr_service.name or "unavailable",
            "tokens": tokens,
            "boxes": boxes,
        }

    try:
        return await run_in_threadpool(_run_read)
    except Exception as exc:  # noqa: BLE001
        logging.warning("Signboard OCR read failed: %s", exc)
        raise HTTPException(
            status_code=400,
            detail="Could not process uploaded image. Ensure it is a valid, uncorrupted photo.",
        ) from exc


class ConfirmPayload(BaseModel):
    node_id: str
    contribute: bool = False


@router.post("/venues/{slug}/localize/{log_id}/confirm")
def confirm_localization(
    slug: str,
    log_id: str,
    payload: ConfirmPayload,
    session: Session = Depends(get_session),
):
    import numpy as np

    v = get_venue_or_404(session, slug)
    log_row = session.exec(select(LocalizeLog).where(LocalizeLog.id == log_id, LocalizeLog.venue_id == v.id)).first()
    if not log_row:
        raise HTTPException(status_code=404, detail="Localization record not found")

    node = session.exec(select(Node).where(Node.id == payload.node_id, Node.venue_id == v.id)).first()
    if not node:
        raise HTTPException(status_code=400, detail="Invalid node_id")

    log_row.confirmed_node = node.id
    session.add(log_row)

    added_photo = False
    promotion_reason = "Feedback logged"
    q_score = 0.0
    existing_node_photos = session.exec(select(Photo).where(Photo.node_id == node.id)).all()
    src_file = MEDIA_DIR / log_row.photo_path

    if payload.contribute and src_file.exists():
        if log_row.predicted_node != node.id or float(log_row.confidence or 0.0) < 0.80:
            promotion_reason = "Dataset promotion requires >=80% verified AI match to prevent mislabeling"
        elif len(existing_node_photos) >= 8:
            promotion_reason = "Node already has full reference coverage (8/8 cap)"
        else:
            dest_rel = f"venues/{v.slug}/photos/{uuid.uuid4().hex[:12]}.webp"
            dest_file = MEDIA_DIR / dest_rel
            dest_file.parent.mkdir(parents=True, exist_ok=True)
            img, _, face_ratio = save_clean_image_with_metrics(src_file.read_bytes(), dest_file, max_side=1600)
            toks = ocr_service.extract_text(img)
            app_ok, q_score, app_reason = check_navigation_applicability(
                img,
                face_area_ratio=face_ratio,
                ocr_tokens=toks,
            )
            if not app_ok or q_score < 0.45:
                dest_file.unlink(missing_ok=True)
                promotion_reason = app_reason or f"Skipped dataset promotion (quality {int(q_score * 100)}% below 45% threshold)"
            else:
                vec = embedder_service.embed(img)
                max_sim = 0.0
                for ep in existing_node_photos:
                    if ep.embedding:
                        e_vec = embedder_service.from_bytes(ep.embedding)
                        if e_vec.shape == vec.shape:
                            sim = float(np.dot(vec, e_vec))
                            if sim > max_sim:
                                max_sim = sim
                if max_sim >= 0.92:
                    dest_file.unlink(missing_ok=True)
                    promotion_reason = f"Near-duplicate angle already indexed ({int(max_sim * 100)}% match)"
                else:
                    p_row = Photo(
                        venue_id=v.id,
                        node_id=node.id,
                        path=dest_rel,
                        source="visitor",
                        quality=q_score,
                        embedding=embedder_service.to_bytes(vec),
                        embedder=embedder_service.name,
                        ocr_text=" ".join(toks),
                    )
                    session.add(p_row)
                    added_photo = True
                    promotion_reason = "Promoted to AI reference dataset (Active Learning)"

    session.commit()
    return {
        "ok": True,
        "added_photo": added_photo,
        "reason": promotion_reason,
        "quality": round(float(q_score), 3),
        "node_photo_count": len(existing_node_photos) + (1 if added_photo else 0),
    }


class RoutePayload(BaseModel):
    from_node: str
    to_node: str
    profile: str = "walk"
    avoid_crowds: bool = False
    heading_deg: Optional[float] = None


@router.post("/venues/{slug}/route")
def venue_route(slug: str, payload: RoutePayload, session: Session = Depends(get_session)):
    v = get_venue_or_404(session, slug)
    profile = payload.profile if payload.profile in ("walk", "wheelchair", "stretcher") else "walk"
    try:
        return compute_venue_route(
            session,
            v,
            from_node=payload.from_node,
            to_node=payload.to_node,
            profile=profile,
            avoid_crowds=payload.avoid_crowds,
            heading_deg=payload.heading_deg,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


class NearestRoutePayload(BaseModel):
    from_node: str
    target_kind: str = "exit"
    profile: str = "walk"
    avoid_crowds: bool = False
    heading_deg: Optional[float] = None


@router.post("/venues/{slug}/route/nearest")
def venue_nearest_route(slug: str, payload: NearestRoutePayload, session: Session = Depends(get_session)):
    v = get_venue_or_404(session, slug)
    profile = payload.profile if payload.profile in ("walk", "wheelchair", "stretcher") else "walk"
    try:
        return compute_nearest_facility_route(
            session,
            v,
            from_node=payload.from_node,
            target_kind=payload.target_kind,
            profile=profile,
            avoid_crowds=payload.avoid_crowds,
            heading_deg=payload.heading_deg,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


class MultiStopRoutePayload(BaseModel):
    stops: List[str]
    profile: str = "walk"
    optimize: bool = False
    avoid_crowds: bool = False
    heading_deg: Optional[float] = None


@router.post("/venues/{slug}/route/multi")
def venue_multistop_route(slug: str, payload: MultiStopRoutePayload, session: Session = Depends(get_session)):
    v = get_venue_or_404(session, slug)
    profile = payload.profile if payload.profile in ("walk", "wheelchair", "stretcher") else "walk"
    try:
        return compute_multistop_route(
            session,
            v,
            stops=payload.stops,
            profile=profile,
            optimize=payload.optimize,
            avoid_crowds=payload.avoid_crowds,
            heading_deg=payload.heading_deg,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# Cross-Device Cloud Venue Sync Relay (/api/cloud-venues)
# ---------------------------------------------------------------------------

import hmac as _hmac
import re as _re

_SAFE_SLUG_RE = _re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
_PROTECTED_SEEDED_SLUGS = {"mite", "city-care", "horizon-campus", "metro-civic"}


def _cloud_venues_dir():
    d = DATA_DIR / "cloud_venues"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _hash_owner_key(raw_key: str) -> str:
    return hashlib.sha256(f"navigator-cloud-owner:{raw_key}".encode("utf-8")).hexdigest()


@router.get("/cloud-venues")
def list_cloud_venues():
    d = _cloud_venues_dir()
    items = []
    files = sorted(
        [p for p in d.glob("*.json") if not p.name.endswith(".meta.json")],
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )[:25]
    for fp in files:
        try:
            items.append(json.loads(fp.read_text(encoding="utf-8")))
        except Exception:
            continue
    return items


@router.get("/cloud-venues/{slug}")
def get_cloud_venue(slug: str):
    clean = slug.strip().lower()
    if not _SAFE_SLUG_RE.match(clean):
        raise HTTPException(status_code=400, detail="Invalid venue slug.")
    fp = _cloud_venues_dir() / f"{clean}.json"
    if not fp.exists():
        raise HTTPException(status_code=404, detail="Cloud venue package not found.")
    try:
        return json.loads(fp.read_text(encoding="utf-8"))
    except Exception as exc:
        raise HTTPException(status_code=500, detail="Corrupt venue package.") from exc


@router.post("/cloud-venues/{slug}")
async def upsert_cloud_venue(
    slug: str,
    payload: dict,
    x_venue_owner_key: Optional[str] = Header(default=None, alias="X-Venue-Owner-Key"),
    session: Session = Depends(get_session),
):
    clean = slug.strip().lower()
    if not _SAFE_SLUG_RE.match(clean):
        raise HTTPException(status_code=400, detail="Invalid venue slug.")
    if clean in _PROTECTED_SEEDED_SLUGS or session.exec(select(Venue).where(Venue.slug == clean)).first() is not None:
        raise HTTPException(
            status_code=403,
            detail="Protected system venue cannot be overwritten via public cloud relay.",
        )
    owner_key = (x_venue_owner_key or "").strip()
    if len(owner_key) < 16:
        raise HTTPException(
            status_code=401,
            detail="Missing or invalid X-Venue-Owner-Key header for venue ownership verification.",
        )
    key_digest = _hash_owner_key(owner_key)
    d = _cloud_venues_dir()
    fp = d / f"{clean}.json"
    meta_fp = d / f"{clean}.meta.json"
    if meta_fp.exists():
        try:
            meta = json.loads(meta_fp.read_text(encoding="utf-8"))
            existing_digest = str(meta.get("owner_key_sha256") or "")
        except Exception:
            existing_digest = ""
        if existing_digest and not _hmac.compare_digest(existing_digest, key_digest):
            raise HTTPException(
                status_code=403,
                detail="This venue slug belongs to another creator workspace.",
            )
    summary = payload.get("summary")
    graph_obj = payload.get("graph")
    if (
        not isinstance(payload, dict)
        or payload.get("slug") != clean
        or not isinstance(summary, dict)
        or not str(summary.get("name") or "").strip()
        or not isinstance(graph_obj, dict)
        or not isinstance(graph_obj.get("nodes"), list)
        or not isinstance(graph_obj.get("edges"), list)
    ):
        raise HTTPException(status_code=400, detail="Invalid portable venue package structure.")

    cov = summary.get("cover_url")
    if isinstance(cov, str) and (cov.strip().lower().startswith("javascript:") or cov.strip().lower().startswith("data:text/")):
        summary["cover_url"] = None

    raw = json.dumps(payload, ensure_ascii=False)
    if len(raw.encode("utf-8")) > 18 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Venue package exceeds 18 MB limit.")

    if not fp.exists():
        existing_pkgs = sorted(
            [p for p in d.glob("*.json") if not p.name.endswith(".meta.json")],
            key=lambda p: p.stat().st_mtime,
        )
        while len(existing_pkgs) >= 50:
            oldest = existing_pkgs.pop(0)
            oldest_meta = oldest.with_name(f"{oldest.stem}.meta.json")
            oldest.unlink(missing_ok=True)
            oldest_meta.unlink(missing_ok=True)

    fp.write_text(raw, encoding="utf-8")
    meta_fp.write_text(json.dumps({"owner_key_sha256": key_digest}), encoding="utf-8")
    return {"ok": True, "slug": clean}


# ---------------------------------------------------------------------------
# Visitor Crowd-Reports Relay (/api/venues/{slug}/reports)
# ---------------------------------------------------------------------------

_ALLOWED_REPORT_ISSUES = {
    "lift_broken",
    "corridor_blocked",
    "room_renamed",
    "missing_photo",
    "other",
}
_SAFE_IMAGE_DATA_URL_RE = _re.compile(r"^data:image/(?:webp|jpeg|jpg|png);base64,[A-Za-z0-9+/=\s]+$")
_SAFE_REPORT_ID_RE = _re.compile(r"^rep-[a-zA-Z0-9_-]{4,40}$")


def _verify_report_admin_or_owner(
    clean_slug: str,
    authorization: str,
    owner_key: str,
    session: Session,
) -> None:
    if authorization.lower().startswith("bearer "):
        payload = decode_token(authorization.split(" ", 1)[1].strip())
        user = session.exec(select(User).where(User.id == payload["sub"])).first()
        if not user or user.role not in ("admin", "uploader", "staff"):
            raise HTTPException(status_code=403, detail="Studio access required.")
        if int(payload.get("tv", 1)) != int(user.token_version or 1):
            raise HTTPException(status_code=401, detail="Session was revoked. Please sign in again.")
        db_venue = session.exec(select(Venue).where(Venue.slug == clean_slug)).first()
        if db_venue is not None:
            assert_venue_write_access(user, db_venue)
        return

    if len(owner_key) >= 16:
        meta_fp = _cloud_venues_dir() / f"{clean_slug}.meta.json"
        if meta_fp.exists():
            try:
                meta = json.loads(meta_fp.read_text(encoding="utf-8"))
                existing_digest = str(meta.get("owner_key_sha256") or "")
            except Exception:
                existing_digest = ""
            if existing_digest and _hmac.compare_digest(existing_digest, _hash_owner_key(owner_key)):
                return

    raise HTTPException(
        status_code=401,
        detail="Admin authentication required to access or resolve venue crowd reports.",
    )


def _crowd_reports_dir():
    d = DATA_DIR / "crowd_reports"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _load_venue_reports(clean_slug: str) -> list[dict]:
    fp = _crowd_reports_dir() / f"{clean_slug}.json"
    if not fp.exists():
        return []
    try:
        data = json.loads(fp.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _save_venue_reports(clean_slug: str, items: list[dict]) -> None:
    fp = _crowd_reports_dir() / f"{clean_slug}.json"
    fp.write_text(json.dumps(items[:100], ensure_ascii=False), encoding="utf-8")


class CrowdReportCreatePayload(BaseModel):
    id: Optional[str] = None
    node_id: str
    node_name: str
    next_node_id: Optional[str] = None
    edge_id: Optional[str] = None
    level: int = 0
    issue_type: str = "corridor_blocked"
    suggested_name: Optional[str] = None
    note: str = ""
    photo_data_url: Optional[str] = None


class CrowdReportResolvePayload(BaseModel):
    status: str
    resolution_summary: Optional[str] = None


@router.get("/venues/{slug}/reports")
def list_venue_crowd_reports(
    slug: str,
    authorization: str = Header(default=""),
    x_venue_owner_key: Optional[str] = Header(default=None, alias="X-Venue-Owner-Key"),
    session: Session = Depends(get_session),
):
    clean = slug.strip().lower()
    if not _SAFE_SLUG_RE.match(clean):
        raise HTTPException(status_code=400, detail="Invalid venue slug.")
    _verify_report_admin_or_owner(clean, authorization, (x_venue_owner_key or "").strip(), session)
    return _load_venue_reports(clean)


@router.post("/venues/{slug}/reports")
def create_venue_crowd_report(slug: str, payload: CrowdReportCreatePayload):
    from datetime import datetime, timezone

    clean = slug.strip().lower()
    if not _SAFE_SLUG_RE.match(clean):
        raise HTTPException(status_code=400, detail="Invalid venue slug.")
    issue_type = payload.issue_type.strip().lower()
    if issue_type not in _ALLOWED_REPORT_ISSUES:
        raise HTTPException(status_code=400, detail="Unsupported issue_type.")
    if payload.photo_data_url:
        if len(payload.photo_data_url) > 900_000:
            raise HTTPException(status_code=413, detail="Attached report photo exceeds size limit.")
        if not _SAFE_IMAGE_DATA_URL_RE.match(payload.photo_data_url.strip()):
            raise HTTPException(status_code=400, detail="Invalid report photo format.")

    items = _load_venue_reports(clean)
    existing_ids = {str(x.get("id") or "") for x in items}
    candidate_id = (payload.id or "").strip()
    if candidate_id and _SAFE_REPORT_ID_RE.match(candidate_id) and candidate_id not in existing_ids:
        rep_id = candidate_id
    else:
        rep_id = f"rep-{uuid.uuid4().hex[:10]}"

    entry = {
        "id": rep_id,
        "slug": clean,
        "node_id": payload.node_id.strip()[:120],
        "node_name": payload.node_name.strip()[:120],
        "next_node_id": (payload.next_node_id or "").strip()[:120] or None,
        "edge_id": (payload.edge_id or "").strip()[:120] or None,
        "level": int(payload.level),
        "issue_type": issue_type,
        "suggested_name": (payload.suggested_name or "").strip()[:80] or None,
        "note": payload.note.strip()[:500],
        "photo_data_url": payload.photo_data_url.strip() if payload.photo_data_url else None,
        "status": "pending",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "resolved_at": None,
        "resolution_summary": None,
    }
    items = [entry] + items
    _save_venue_reports(clean, items)
    return entry


@router.patch("/venues/{slug}/reports/{report_id}")
def resolve_venue_crowd_report(
    slug: str,
    report_id: str,
    payload: CrowdReportResolvePayload,
    authorization: str = Header(default=""),
    x_venue_owner_key: Optional[str] = Header(default=None, alias="X-Venue-Owner-Key"),
    session: Session = Depends(get_session),
):
    from datetime import datetime, timezone

    clean = slug.strip().lower()
    if not _SAFE_SLUG_RE.match(clean):
        raise HTTPException(status_code=400, detail="Invalid venue slug.")
    _verify_report_admin_or_owner(clean, authorization, (x_venue_owner_key or "").strip(), session)
    if payload.status not in ("pending", "approved", "dismissed"):
        raise HTTPException(status_code=400, detail="Invalid report status.")

    items = _load_venue_reports(clean)
    updated = None
    for item in items:
        if item.get("id") == report_id:
            item["status"] = payload.status
            item["resolved_at"] = (
                None if payload.status == "pending" else datetime.now(timezone.utc).isoformat()
            )
            if payload.resolution_summary is not None:
                item["resolution_summary"] = payload.resolution_summary.strip()[:240]
            updated = item
            break
    if not updated:
        raise HTTPException(status_code=404, detail="Report not found.")
    _save_venue_reports(clean, items)
    return updated


