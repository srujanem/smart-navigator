import base64
import hashlib
import hmac
from io import BytesIO
import json
from types import SimpleNamespace
import time

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from app.config import ADMIN_EMAIL, ADMIN_PASSWORD, MEDIA_DIR
from app.db import engine
from app.main import app
from app.models import LocalizeLog, User
from app.services.vision.quality import check_navigation_applicability, pick_best_display_photo
from sqlmodel import Session, select


def _jpeg_bytes(color: tuple[int, int, int], with_pattern: bool = False) -> bytes:
    im = Image.new("RGB", (360, 360), color)
    if with_pattern:
        draw = ImageDraw.Draw(im)
        for i in range(0, 360, 30):
            draw.line([(i, 0), (i, 360)], fill=(20, 20, 20), width=3)
            draw.line([(0, i), (360, i)], fill=(230, 230, 230), width=2)
    buf = BytesIO()
    im.save(buf, format="JPEG", quality=90)
    return buf.getvalue()


def test_security_backholes_closed_and_vision_filters():
    uniq_ts = int(time.time() * 1000)
    uniq_email = f"sec_test_{uniq_ts}@example.com"
    test_slug = f"sec-test-venue-{uniq_ts}"
    created_log_id = None
    admin_headers: dict[str, str] = {}
    with TestClient(app) as client:
        try:
            # 1. Public Swagger / OpenAPI docs are disabled by default
            assert client.get("/docs").status_code == 404
            assert client.get("/redoc").status_code == 404
            assert client.get("/openapi.json").status_code == 404

            # 2. Forged JWT signed with old hardcoded dev-secret fails cleanly with 401
            payload = {"sub": "a2754a09235c", "role": "admin", "tv": 1, "exp": int(time.time()) + 3600}
            body_b64 = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
            bad_sig = base64.urlsafe_b64encode(
                hmac.new(b"dev-secret-change-me", body_b64.encode(), hashlib.sha256).digest()
            ).decode().rstrip("=")
            forged_res = client.get(
                "/api/admin/venues",
                headers={"Authorization": f"Bearer {body_b64}.{bad_sig}"},
            )
            assert forged_res.status_code == 401

            # Create an isolated temporary venue for security & routing assertions (cleaned up in finally)
            admin_tok = client.post(
                "/api/auth/login",
                json={"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD},
            )
            assert admin_tok.status_code == 200
            admin_headers = {"Authorization": f"Bearer {admin_tok.json()['token']}"}

            v_create = client.post(
                "/api/admin/venues",
                headers=admin_headers,
                json={"name": "Security Test Venue", "slug": test_slug, "type": "campus"},
            )
            assert v_create.status_code == 200
            v_detail = client.get(f"/api/venues/{test_slug}").json()
            bldg = v_detail["buildings"][0]
            fl = bldg["floors"][0]
            v_graph = client.get(f"/api/venues/{test_slug}/graph").json()
            node_a_id = v_graph["nodes"][0]["id"]
            n_b = client.post(
                f"/api/admin/venues/{test_slug}/nodes",
                headers=admin_headers,
                json={
                    "building_id": bldg["id"],
                    "floor_id": fl["id"],
                    "name": "Pharmacy",
                    "kind": "room",
                    "x": 30.0,
                    "y": 15.0,
                    "is_place": True,
                    "auto_connect": True,
                },
            )
            assert n_b.status_code == 200
            node_b_id = n_b.json()["id"]

            # 3. Registration forces role="uploader" even when account_type="staff" is sent,
            #    and enforces strict tenant isolation against another venue's overview/dataset.
            reg = client.post(
                "/api/auth/register",
                json={
                    "name": "Security Tester",
                    "email": uniq_email,
                    "password": "TestPassword!2026",
                    "organization": "Test Campus",
                    "account_type": "staff",
                },
            )
            assert reg.status_code == 200
            reg_data = reg.json()
            assert reg_data["user"]["role"] == "uploader"
            assert reg.headers.get("cache-control") == "no-store"
            user_headers = {"Authorization": f"Bearer {reg_data['token']}"}

            assert client.get(f"/api/admin/venues/{test_slug}/overview", headers=user_headers).status_code == 403
            assert client.get(f"/api/admin/venues/{test_slug}/dataset", headers=user_headers).status_code == 403
            assert client.get("/api/admin/venues", headers=user_headers).json() == []

            # 4. Security headers & owner_id scrubbed from public venue summary
            v_res = client.get(f"/api/venues/{test_slug}")
            assert v_res.status_code == 200
            assert v_res.headers.get("x-content-type-options") == "nosniff"
            assert v_res.headers.get("x-frame-options") == "DENY"
            assert "owner_id" not in v_res.json()

            # 5. Unsigned /media/venues/*/queries/* is blocked with 403, while signed URL returns 200
            sample_img = _jpeg_bytes((125, 130, 140), with_pattern=True)
            loc = client.post(
                f"/api/venues/{test_slug}/localize",
                files={"file": ("corridor.jpg", sample_img, "image/jpeg")},
            )
            assert loc.status_code == 200
            created_log_id = loc.json().get("log_id")
            signed_url = loc.json()["query_photo_url"]
            assert "?exp=" in signed_url and "&sig=" in signed_url
            unsigned_url = signed_url.split("?", 1)[0]
            assert client.get(unsigned_url).status_code == 403
            assert client.get(signed_url).status_code == 200

            # 6. Non-navigation images (dark, blank white wall, low-entropy grey, fake HTML magic bytes) rejected
            dark_img = Image.new("RGB", (320, 320), (8, 8, 8))
            ok_dark, _, _ = check_navigation_applicability(dark_img)
            assert not ok_dark

            white_img = Image.new("RGB", (320, 320), (250, 250, 250))
            ok_white, _, _ = check_navigation_applicability(white_img)
            assert not ok_white

            flat_grey = Image.new("RGB", (320, 320), (140, 140, 140))
            ok_flat, _, _ = check_navigation_applicability(flat_grey)
            assert not ok_flat

            fake_res = client.post(
                f"/api/admin/venues/{test_slug}/photos",
                headers=admin_headers,
                data={"node_id": node_a_id},
                files=[("files", ("payload.jpg", b"<html><script>alert(1)</script></html>", "image/jpeg"))],
            )
            assert fake_res.status_code == 200
            assert len(fake_res.json()["rejected"]) == 1
            assert len(fake_res.json()["accepted"]) == 0

            # 7. pick_best_display_photo prioritizes OCR-verified room door photo over higher-quality unverified shot
            node_304 = SimpleNamespace(name="Room 304")
            p_wrong_high_q = SimpleNamespace(path="wrong.webp", thumbnail_path=None, media_type="photo", ocr_text="", source="uploader", quality=0.92)
            p_conflict = SimpleNamespace(path="other.webp", thumbnail_path=None, media_type="photo", ocr_text="308", source="uploader", quality=0.95)
            p_verified = SimpleNamespace(path="door304.webp", thumbnail_path=None, media_type="photo", ocr_text="304", source="uploader", quality=0.68)
            best = pick_best_display_photo(node_304, [p_wrong_high_q, p_conflict, p_verified])
            assert best is p_verified

            # 8. Human-readable directions include short_action, steps_count, passing_landmarks, and door_side
            r_res = client.post(
                f"/api/venues/{test_slug}/route",
                json={"from_node": node_a_id, "to_node": node_b_id},
            )
            assert r_res.status_code == 200
            steps = r_res.json()["steps"]
            assert len(steps) >= 2
            assert all("short_action" in st and "steps_count" in st and "passing_landmarks" in st for st in steps)
            assert any(st["steps_count"] > 0 for st in steps)

            # 9. Exact-node pinning keeps uploaded photo on chosen node and PATCH supports 1-tap reassignment
            pin_img = _jpeg_bytes((125, 130, 140), with_pattern=True)
            up = client.post(
                f"/api/admin/venues/{test_slug}/photos",
                headers=admin_headers,
                data={"node_id": node_a_id, "exact_node": "true"},
                files=[("files", ("pinned_door.jpg", pin_img, "image/jpeg"))],
            )
            assert up.status_code == 200
            accepted = up.json()["accepted"]
            assert len(accepted) == 1
            pid = accepted[0]["id"]
            try:
                assert accepted[0]["node_id"] == node_a_id
                mv = client.patch(
                    f"/api/admin/photos/{pid}",
                    headers=admin_headers,
                    json={"node_id": node_b_id, "heading_deg": 90},
                )
                assert mv.status_code == 200
                assert mv.json()["node_id"] == node_b_id
                assert mv.json()["heading_deg"] == 90
            finally:
                client.delete(f"/api/admin/photos/{pid}", headers=admin_headers)
        finally:
            if admin_headers:
                client.delete(f"/api/admin/venues/{test_slug}", headers=admin_headers)
            with Session(engine) as s:
                test_u = s.exec(select(User).where(User.email == uniq_email)).first()
                if test_u:
                    s.delete(test_u)
                if created_log_id:
                    test_l = s.exec(select(LocalizeLog).where(LocalizeLog.id == created_log_id)).first()
                    if test_l:
                        (MEDIA_DIR / test_l.photo_path).unlink(missing_ok=True)
                        s.delete(test_l)
                s.commit()


def test_blueprint_room_ocr_endpoint():
    import io
    from PIL import Image, ImageDraw, ImageFont

    # Synthesize a crisp floorplan PNG with room boxes and text labels
    img = Image.new("RGB", (900, 600), (255, 255, 255))
    draw = ImageDraw.Draw(img)
    draw.rectangle((40, 40, 860, 560), outline=(30, 30, 30), width=4)
    draw.rectangle((60, 60, 320, 260), outline=(40, 40, 40), width=3)
    draw.rectangle((340, 60, 600, 260), outline=(40, 40, 40), width=3)
    draw.rectangle((620, 60, 840, 260), outline=(40, 40, 40), width=3)
    draw.rectangle((60, 340, 320, 540), outline=(40, 40, 40), width=3)

    try:
        font = ImageFont.truetype("arial.ttf", 44)
    except Exception:
        font = ImageFont.load_default()

    draw.text((135, 135), "101", fill=(10, 10, 10), font=font)
    draw.text((415, 135), "102", fill=(10, 10, 10), font=font)
    draw.text((675, 135), "LIFT", fill=(10, 10, 10), font=font)
    draw.text((130, 415), "LAB 204", fill=(10, 10, 10), font=font)

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    png_bytes = buf.getvalue()

    with TestClient(app) as client:
        # Unauthenticated requests must be rejected with 401
        unauth = client.post(
            "/api/blueprint/detect-rooms",
            files={"file": ("floor1.png", png_bytes, "image/png")},
        )
        assert unauth.status_code == 401

        tok = client.post(
            "/api/auth/login",
            json={"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD},
        )
        assert tok.status_code == 200
        admin_headers = {"Authorization": f"Bearer {tok.json()['token']}"}

        # Invalid payload rejected with 400
        bad = client.post(
            "/api/blueprint/detect-rooms",
            headers=admin_headers,
            files={"file": ("bad.png", b"not an image", "image/png")},
        )
        assert bad.status_code == 400

        # Valid floorplan returns structured label list + image dimensions
        res = client.post(
            "/api/blueprint/detect-rooms",
            headers=admin_headers,
            files={"file": ("floor1.png", png_bytes, "image/png")},
        )
        assert res.status_code == 200
        data = res.json()
        assert data["ok"] is True
        assert data["width"] == 900
        assert data["height"] == 600
        assert isinstance(data["labels"], list)
        # When RapidOCR is loaded (standard local backend), verify rooms & lift are detected & classified!
        if data["engine"] and data["engine"] != "unavailable":
            names = [lbl["name"].lower() for lbl in data["labels"]]
            assert any("101" in nm for nm in names), f"Expected 101 in {names}"
            assert any("102" in nm for nm in names), f"Expected 102 in {names}"
            lift_hits = [lbl for lbl in data["labels"] if lbl["kind"] == "lift"]
            assert len(lift_hits) >= 1, f"Expected lift classification in {data['labels']}"


def test_visitor_crowd_reports_lifecycle():
    from app.config import DATA_DIR

    test_slug = "pytest-crowd-venue"
    report_file = DATA_DIR / "crowd_reports" / f"{test_slug}.json"
    report_file.unlink(missing_ok=True)
    try:
        with TestClient(app) as client:
            # 0. Malicious photo_data_url is rejected with 400
            bad_rep = client.post(
                f"/api/venues/{test_slug}/reports",
                json={
                    "node_id": "cc:lift-1",
                    "node_name": "East Lift",
                    "level": 1,
                    "issue_type": "lift_broken",
                    "note": "XSS test",
                    "photo_data_url": "javascript:alert(1)",
                },
            )
            assert bad_rep.status_code == 400

            # 1. Create a pending crowd report (open to visitors)
            created = client.post(
                f"/api/venues/{test_slug}/reports",
                json={
                    "node_id": "cc:lift-1",
                    "node_name": "East Lift",
                    "level": 1,
                    "issue_type": "lift_broken",
                    "note": "Door stuck on Floor 1",
                },
            )
            assert created.status_code == 200
            rep = created.json()
            assert rep["status"] == "pending"
            assert rep["issue_type"] == "lift_broken"
            rep_id = rep["id"]

            # 2. Unauthenticated GET and PATCH must fail with 401
            assert client.get(f"/api/venues/{test_slug}/reports").status_code == 401
            assert (
                client.patch(
                    f"/api/venues/{test_slug}/reports/{rep_id}",
                    json={"status": "approved"},
                ).status_code
                == 401
            )

            # 3. Authenticated Admin GET & PATCH succeed with 200
            tok = client.post(
                "/api/auth/login",
                json={"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD},
            )
            assert tok.status_code == 200
            admin_headers = {"Authorization": f"Bearer {tok.json()['token']}"}

            listed = client.get(f"/api/venues/{test_slug}/reports", headers=admin_headers)
            assert listed.status_code == 200
            assert any(r["id"] == rep_id for r in listed.json())

            resolved = client.patch(
                f"/api/venues/{test_slug}/reports/{rep_id}",
                headers=admin_headers,
                json={
                    "status": "approved",
                    "resolution_summary": "Closed East Lift shaft & rerouted visitors",
                },
            )
            assert resolved.status_code == 200
            assert resolved.json()["status"] == "approved"
            assert resolved.json()["resolved_at"] is not None
    finally:
        report_file.unlink(missing_ok=True)


def test_owner_key_blueprint_and_video_door_sign_ocr():
    import io
    from PIL import Image, ImageDraw, ImageFont

    try:
        font = ImageFont.truetype("arial.ttf", 52)
    except Exception:
        font = ImageFont.load_default()

    # 1. Hostel blueprint with alphanumeric & standard rooms + stairs
    bp = Image.new("RGB", (920, 560), (255, 255, 255))
    d_bp = ImageDraw.Draw(bp)
    d_bp.rectangle((40, 40, 880, 520), outline=(25, 25, 25), width=4)
    d_bp.rectangle((60, 60, 300, 240), outline=(40, 40, 40), width=3)
    d_bp.rectangle((330, 60, 570, 240), outline=(40, 40, 40), width=3)
    d_bp.rectangle((600, 60, 850, 240), outline=(40, 40, 40), width=3)
    d_bp.text((125, 125), "G-02", fill=(10, 10, 10), font=font)
    d_bp.text((405, 125), "103", fill=(10, 10, 10), font=font)
    d_bp.text((645, 125), "STAIRS", fill=(10, 10, 10), font=font)
    bp_buf = io.BytesIO()
    bp.save(bp_buf, format="PNG")

    # 2. Simulated corridor video frame showing a room door with center doorplate "103"
    door = Image.new("RGB", (720, 960), (222, 224, 228))
    d_door = ImageDraw.Draw(door)
    d_door.rectangle((180, 120, 540, 920), fill=(165, 122, 84), outline=(80, 55, 35), width=6)
    d_door.rectangle((265, 340, 455, 430), fill=(248, 248, 250), outline=(30, 30, 35), width=3)
    d_door.text((310, 356), "103", fill=(12, 12, 15), font=font)
    door_buf = io.BytesIO()
    door.save(door_buf, format="JPEG", quality=92)

    with TestClient(app) as client:
        # Vault creator workspace X-Venue-Owner-Key can scan blueprints directly
        bp_res = client.post(
            "/api/blueprint/detect-rooms",
            headers={"X-Venue-Owner-Key": "vault_owner_key_test_1234567890"},
            files={"file": ("hostel_bp.png", bp_buf.getvalue(), "image/png")},
        )
        assert bp_res.status_code == 200
        bp_data = bp_res.json()
        assert bp_data["ok"] is True
        if bp_data["engine"] and bp_data["engine"] != "unavailable":
            bp_names = [lbl["name"].lower() for lbl in bp_data["labels"]]
            assert any("103" in nm for nm in bp_names), f"Expected 103 in {bp_names}"
            assert any("stair" in nm for nm in bp_names), f"Expected stairs in {bp_names}"

        # Center-door video keyframe OCR endpoint reads "103" crisply
        sign_res = client.post(
            "/api/ocr/read-sign",
            files={"file": ("walk_frame.jpg", door_buf.getvalue(), "image/jpeg")},
        )
        assert sign_res.status_code == 200
        sign_data = sign_res.json()
        assert sign_data["ok"] is True
        if sign_data["engine"] and sign_data["engine"] != "unavailable":
            assert any("103" in tok for tok in sign_data["tokens"]), f"Expected 103 in {sign_data['tokens']}"



