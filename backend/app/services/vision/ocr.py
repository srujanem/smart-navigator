"""Optical Character Recognition (OCR) for room plaques, department signs & directional boards."""
from __future__ import annotations

import logging
import re
import threading
from typing import List, Optional, Tuple
import numpy as np
from PIL import Image

from ...config import ENABLE_OCR, LOW_MEMORY_MODE

log = logging.getLogger(__name__)


class OCRService:
    def __init__(self) -> None:
        self._loaded = False
        self._engine = None
        self._name: Optional[str] = None
        self._lock = threading.Lock()

    def _ensure_loaded(self) -> None:
        if self._loaded:
            return
        with self._lock:
            if self._loaded:
                return
            self._loaded = True
            if not ENABLE_OCR:
                return
            try:
                from rapidocr_onnxruntime import RapidOCR  # type: ignore

                self._engine = RapidOCR(
                    det_limit_side_len=736 if LOW_MEMORY_MODE else 1024,
                    det_db_box_thresh=0.35,
                    det_db_thresh=0.22,
                    intra_op_num_threads=1 if LOW_MEMORY_MODE else -1,
                    inter_op_num_threads=1 if LOW_MEMORY_MODE else -1,
                )
                self._name = "rapidocr-ppocrv4"
                log.info("RapidOCR engine initialized.")
            except Exception as exc:  # noqa: BLE001
                log.warning("OCR unavailable (%s)", exc)
                self._engine = None
                self._name = None

    @property
    def name(self) -> Optional[str]:
        self._ensure_loaded()
        return self._name

    @staticmethod
    def _clean_plaque_token(text: str) -> str:
        cleaned = re.sub(r"\s+", " ", text).strip()
        # Normalize common OCR confusions on 2-to-5-char room number plaques (e.g. "3O8" -> "308", "1O2" -> "102", "G-O1" -> "G-01")
        m_pref = re.match(r"^([A-Za-z]-?)([0-9OoQDIl|:!ZSsB]{2,4})$", cleaned)
        if m_pref:
            trans = str.maketrans({
                "O": "0", "o": "0", "Q": "0", "D": "0",
                "I": "1", "l": "1", "|": "1", ":": "1", "!": "1",
                "Z": "2", "S": "5", "s": "5", "B": "8",
            })
            tail = m_pref.group(2).translate(trans)
            if tail.isdigit():
                return f"{m_pref.group(1).upper()}{tail}"
        if 2 <= len(cleaned) <= 4 and sum(ch.isdigit() for ch in cleaned) >= max(1, len(cleaned) - 1):
            trans = str.maketrans({
                "O": "0", "o": "0", "Q": "0", "D": "0",
                "I": "1", "l": "1", "|": "1", ":": "1", "!": "1",
                "Z": "2", "S": "5", "s": "5", "B": "8",
            })
            cand = cleaned.translate(trans)
            if cand.isdigit():
                return cand
        return cleaned

    def extract_boxes(self, img: Image.Image) -> Tuple[List[str], List[dict]]:
        self._ensure_loaded()
        if self._engine is None:
            return [], []
        try:
            from PIL import ImageEnhance, ImageOps

            orig_rgb = img.convert("RGB")
            if max(orig_rgb.size) > 1800:
                scale_hi = 1800 / float(max(orig_rgb.size))
                orig_rgb = orig_rgb.resize(
                    (int(orig_rgb.width * scale_hi), int(orig_rgb.height * scale_hi)),
                    Image.Resampling.LANCZOS,
                )
            hi_w, hi_h = max(1, orig_rgb.width), max(1, orig_rgb.height)

            rgb = orig_rgb
            if max(rgb.size) > 1024:
                scale = 1024 / float(max(rgb.size))
                rgb = rgb.resize((int(rgb.width * scale), int(rgb.height * scale)), Image.Resampling.BILINEAR)
            w_px, h_px = max(1, rgb.width), max(1, rgb.height)
            arr = np.asarray(rgb)[:, :, ::-1]  # RGB -> BGR for RapidOCR
            with self._lock:
                result, _ = self._engine(arr)
            tokens: list[str] = []
            boxes: list[dict] = []
            seen_lower: set[str] = set()

            def _ingest_detections(
                raw_items,
                ox0: float = 0.0,
                oy0: float = 0.0,
                scale_x: float = 1.0,
                scale_y: float = 1.0,
                ref_w: int = 1,
                ref_h: int = 1,
                secondary: bool = False,
                min_conf_override: Optional[float] = None,
            ) -> None:
                for item in (raw_items or []):
                    poly = item[0]
                    raw_text = str(item[1]).strip()
                    conf = float(item[2])
                    cleaned = self._clean_plaque_token(raw_text)
                    is_room_num = bool(
                        re.match(r"^(?:room\s*)?[a-zA-Z]?\s*-?\s*\d{1,4}[a-zA-Z]?$", cleaned, re.I)
                    )
                    min_conf = min_conf_override if min_conf_override is not None else (0.34 if is_room_num else 0.44)
                    if conf < min_conf or (len(cleaned) < 2 and not (cleaned.isdigit() and conf >= 0.72)):
                        continue
                    if cleaned.lower() not in seen_lower:
                        if secondary and re.search(r"\b[a-zA-Z]?-?\d{2,4}\b", cleaned):
                            tokens.insert(0, cleaned)
                        else:
                            tokens.append(cleaned)
                        seen_lower.add(cleaned.lower())
                        try:
                            xs = [ox0 + (float(pt[0]) / max(1, ref_w)) * scale_x for pt in poly]
                            ys = [oy0 + (float(pt[1]) / max(1, ref_h)) * scale_y for pt in poly]
                            x0, y0 = max(0.0, min(xs)), max(0.0, min(ys))
                            x1, y1 = min(1.0, max(xs)), min(1.0, max(ys))
                            box_dict = {
                                "x": round(x0, 4),
                                "y": round(y0, 4),
                                "w": round(max(0.02, x1 - x0), 4),
                                "h": round(max(0.02, y1 - y0), 4),
                                "text": cleaned,
                                "confidence": round(conf, 3),
                            }
                            if secondary and re.search(r"\b[a-zA-Z]?-?\d{2,4}\b", cleaned):
                                boxes.insert(0, box_dict)
                            else:
                                boxes.append(box_dict)
                        except Exception:  # noqa: BLE001
                            pass
                    if len(tokens) >= 12:
                        break

            _ingest_detections(result, 0.0, 0.0, 1.0, 1.0, w_px, h_px, secondary=False)

            def _has_room_digits() -> bool:
                return any(
                    re.search(r"(?:^|\b)(?:room\s*)?[a-zA-Z]?-?\d{2,4}[a-zA-Z]?(?:\b|$)", t, re.I)
                    for t in tokens
                )

            def _run_upscaled_crop(
                rx0: float,
                ry0: float,
                rx1: float,
                ry1: float,
                zoom: float,
                cutoff: int = 1,
                min_conf_override: Optional[float] = None,
            ) -> None:
                cx0, cy0 = int(hi_w * rx0), int(hi_h * ry0)
                cx1, cy1 = max(cx0 + 32, min(hi_w, int(hi_w * rx1))), max(cy0 + 32, min(hi_h, int(hi_h * ry1)))
                sub = orig_rgb.crop((cx0, cy0, cx1, cy1))
                sub = ImageOps.autocontrast(sub, cutoff=cutoff)
                sub = ImageEnhance.Sharpness(sub).enhance(2.0)
                up_w, up_h = max(32, int(sub.width * zoom)), max(32, int(sub.height * zoom))
                sub_up = sub.resize((up_w, up_h), Image.Resampling.LANCZOS)
                with self._lock:
                    res_sub, _ = self._engine(np.asarray(sub_up)[:, :, ::-1])
                _ingest_detections(
                    res_sub,
                    ox0=cx0 / float(hi_w),
                    oy0=cy0 / float(hi_h),
                    scale_x=(cx1 - cx0) / float(hi_w),
                    scale_y=(cy1 - cy0) / float(hi_h),
                    ref_w=up_w,
                    ref_h=up_h,
                    secondary=True,
                    min_conf_override=min_conf_override,
                )

            # Pass 2A: Full-Res Door-Lintel & Center Door-Plaque Crops
            if not _has_room_digits():
                _run_upscaled_crop(0.0, 0.0, 1.0, 0.50, zoom=1.4, cutoff=1)
            if not _has_room_digits():
                _run_upscaled_crop(0.18, 0.14, 0.82, 0.72, zoom=1.55, cutoff=1, min_conf_override=0.36)

            # Pass 2B: Full-Res Side-Wall Doorway Edge Crops for angled corridor door plaques
            if not _has_room_digits():
                _run_upscaled_crop(0.0, 0.08, 0.42, 0.68, zoom=1.6, cutoff=2, min_conf_override=0.40)
            if not _has_room_digits():
                _run_upscaled_crop(0.58, 0.08, 1.0, 0.68, zoom=1.6, cutoff=2, min_conf_override=0.40)

            return tokens[:12], boxes[:12]
        except Exception as exc:  # noqa: BLE001
            log.warning("OCR extraction error: %s", exc)
            return [], []

    def extract_text(self, img: Image.Image) -> List[str]:
        tokens, _ = self.extract_boxes(img)
        return tokens

    @staticmethod
    def _classify_blueprint_label(text: str) -> tuple[str, str, bool]:
        low = text.lower().strip()
        if any(k in low for k in ("lift", "elev", "elevator")):
            return "lift", "transit", True
        if any(k in low for k in ("stair", "steps", "staircase", "stairwell", "up/dn")):
            return "stairs", "transit", True
        if any(k in low for k in ("wc", "w.c", "washroom", "toilet", "restroom", "lavatory", "gents", "ladies", "bath")):
            return "washroom", "amenities", True
        if any(k in low for k in ("emergency", "trauma", "casualty", "er ", "icu", "triage")):
            return "emergency", "emergency", True
        if any(k in low for k in ("fire exit", "exit", "evacuation")):
            return "exit", "safety", True
        if any(k in low for k in ("entrance", "entry", "main gate", "gate", "foyer", "porch")):
            return "entrance", "entrance", True
        if any(k in low for k in ("reception", "help desk", "enquiry", "inquiry", "info", "registration", "front desk", "warden", "office")):
            return "reception", "administration", True
        if any(k in low for k in ("pharmacy", "chemist", "dispensary", "medical store")):
            return "pharmacy", "pharmacy", True
        if any(k in low for k in ("cafe", "cafeteria", "canteen", "dining", "mess", "pantry", "kitchen", "food")):
            return "cafeteria", "amenities", True
        if any(k in low for k in ("corridor", "hallway", "passage", "walkway", "lobby", "atrium", "veranda", "balcony")):
            return "corridor", "transit", False
        if any(k in low for k in ("lab", "workshop", "studio", "library", "auditorium", "seminar")):
            return "room", "labs", True
        return "room", "rooms", True

    @staticmethod
    def _is_architectural_noise(text: str) -> bool:
        t = text.strip()
        if len(t) < 2:
            return True
        if re.match(r"^[^A-Za-z0-9]+$", t):
            return True
        # Scale notations & pure dimension labels (e.g., 1:100, 3.5m, 12'-6", 4500mm, 12x10, SQ.FT)
        if re.match(r"^(scale\s*)?\d+\s*:\s*\d+$", t, re.I):
            return True
        if re.match(r"^\d+(\.\d+)?\s*(mm|cm|m|ft|in|sq\.?ft|sqm|'|\")$", t, re.I):
            return True
        if re.match(r"^\d+(\.\d+)?\s*['\"]?\s*[x×]\s*\d+(\.\d+)?\s*['\"]?$", t, re.I):
            return True
        if re.match(r"^(n|s|e|w|ne|nw|se|sw|dn|up|typ|nts|dwg|rev|date|sheet|floor\s*plan|ground\s*floor|first\s*floor|second\s*floor|legend|notes?)$", t, re.I):
            return True
        # Bare 4-digit millimeter measurements >= 1000 ending in 00 (e.g. 3000, 4500)
        if re.match(r"^[1-9]\d00$", t) and int(t) >= 1500:
            return True
        return False

    def extract_blueprint_labels(self, img: Image.Image) -> Tuple[List[dict], int, int]:
        """
        High-resolution multi-pass OCR specifically tuned for architectural floorplans & CAD drawings.
        Detects up to 120 room/facility labels with normalized bounding boxes, merges stacked multi-line
        room titles (e.g., 'ROOM' + '101' -> 'Room 101'), and classifies node kinds automatically.
        """
        self._ensure_loaded()
        rgb = img.convert("RGB")
        orig_w, orig_h = max(1, rgb.width), max(1, rgb.height)
        if self._engine is None:
            return [], orig_w, orig_h

        try:
            from PIL import ImageOps

            # Upscale small blueprints and cap huge ones at 2000px so thin architectural fonts are crisp
            work = rgb
            max_dim = max(work.width, work.height)
            if max_dim > 2000:
                sc = 2000.0 / max_dim
                work = work.resize((int(work.width * sc), int(work.height * sc)), Image.Resampling.LANCZOS)
            elif max_dim < 1100:
                sc = min(2.0, 1400.0 / max(1, max_dim))
                work = work.resize((int(work.width * sc), int(work.height * sc)), Image.Resampling.LANCZOS)

            ww, wh = max(1, work.width), max(1, work.height)
            raw_boxes: list[dict] = []

            def _run_pass(sub_img: Image.Image, ox0: float, oy0: float, sx: float, sy: float) -> None:
                sw, sh = max(1, sub_img.width), max(1, sub_img.height)
                arr = np.asarray(sub_img)[:, :, ::-1]
                with self._lock:
                    res, _ = self._engine(arr)
                for item in (res or []):
                    poly = item[0]
                    raw_text = re.sub(r"\s+", " ", str(item[1])).strip()
                    conf = float(item[2])
                    cleaned = self._clean_plaque_token(raw_text)
                    is_single_digit = len(cleaned) == 1 and cleaned.isdigit() and conf >= 0.68
                    if conf < 0.36 or (not is_single_digit and self._is_architectural_noise(cleaned)):
                        continue
                    xs = [ox0 + (float(pt[0]) / sw) * sx for pt in poly]
                    ys = [oy0 + (float(pt[1]) / sh) * sy for pt in poly]
                    x0, y0 = max(0.0, min(xs)), max(0.0, min(ys))
                    x1, y1 = min(1.0, max(xs)), min(1.0, max(ys))
                    cx = (x0 + x1) * 0.5
                    cy = (y0 + y1) * 0.5
                    raw_boxes.append({
                        "x0": x0, "y0": y0, "x1": x1, "y1": y1,
                        "cx": cx, "cy": cy,
                        "w": max(0.012, x1 - x0),
                        "h": max(0.012, y1 - y0),
                        "text": cleaned,
                        "confidence": conf,
                    })

            # Pass 1: Full architectural sheet
            _run_pass(ImageOps.autocontrast(work, cutoff=1), 0.0, 0.0, 1.0, 1.0)

            # Pass 2: 2x2 overlapping quadrant tiles for small text on dense floorplans
            if max(ww, wh) >= 900:
                tiles = [
                    (0.0, 0.0, 0.56, 0.56),
                    (0.44, 0.0, 1.0, 0.56),
                    (0.0, 0.44, 0.56, 1.0),
                    (0.44, 0.44, 1.0, 1.0),
                ]
                for tx0, ty0, tx1, ty1 in tiles:
                    px0, py0 = int(ww * tx0), int(wh * ty0)
                    px1, py1 = int(ww * tx1), int(wh * ty1)
                    if px1 - px0 < 120 or py1 - py0 < 120:
                        continue
                    sub = ImageOps.autocontrast(work.crop((px0, py0, px1, py1)), cutoff=1)
                    _run_pass(sub, px0 / ww, py0 / wh, (px1 - px0) / ww, (py1 - py0) / wh)

            # Deduplicate overlapping detections from full + tiled passes
            raw_boxes.sort(key=lambda b: (b["confidence"], len(b["text"])), reverse=True)
            deduped: list[dict] = []
            for b in raw_boxes:
                dup = False
                for ex in deduped:
                    dist = ((b["cx"] - ex["cx"]) ** 2 + (b["cy"] - ex["cy"]) ** 2) ** 0.5
                    if dist < max(0.028, min(b["w"], ex["w"]) * 0.65):
                        if b["text"].lower() == ex["text"].lower() or b["text"].lower() in ex["text"].lower() or ex["text"].lower() in b["text"].lower():
                            dup = True
                            break
                        if dist < 0.018:
                            dup = True
                            break
                if not dup:
                    deduped.append(b)

            # Merge vertically stacked 2-line room labels (e.g. "ROOM" above "101", "AI" above "LAB")
            deduped.sort(key=lambda b: (round(b["cy"], 3), b["cx"]))
            merged: list[dict] = []
            used_idx: set[int] = set()
            for i, a in enumerate(deduped):
                if i in used_idx:
                    continue
                cur = dict(a)
                for j in range(i + 1, len(deduped)):
                    if j in used_idx:
                        continue
                    b = deduped[j]
                    v_gap = b["y0"] - cur["y1"]
                    h_overlap = min(cur["x1"], b["x1"]) - max(cur["x0"], b["x0"])
                    x_close = abs(cur["cx"] - b["cx"]) <= max(cur["w"], b["w"]) * 0.72
                    max_line_h = max(cur["h"], b["h"])
                    if -0.008 <= v_gap <= max(0.025, max_line_h * 1.15) and (h_overlap > -0.015 or x_close):
                        combined = f"{cur['text']} {b['text']}".strip()
                        if len(combined) <= 34:
                            cur["text"] = combined
                            cur["x0"] = min(cur["x0"], b["x0"])
                            cur["y0"] = min(cur["y0"], b["y0"])
                            cur["x1"] = max(cur["x1"], b["x1"])
                            cur["y1"] = max(cur["y1"], b["y1"])
                            cur["cx"] = (cur["x0"] + cur["x1"]) * 0.5
                            cur["cy"] = (cur["y0"] + cur["y1"]) * 0.5
                            cur["w"] = cur["x1"] - cur["x0"]
                            cur["h"] = cur["y1"] - cur["y0"]
                            cur["confidence"] = (cur["confidence"] + b["confidence"]) * 0.5
                            used_idx.add(j)
                            break
                merged.append(cur)

            out: list[dict] = []
            for m in merged[:120]:
                raw_lbl = m["text"].strip()
                is_confident_single_room = len(raw_lbl) == 1 and raw_lbl.isdigit() and raw_lbl != "0" and m["confidence"] >= 0.80
                if not is_confident_single_room and self._is_architectural_noise(raw_lbl):
                    continue
                # Format bare room numbers nicely (e.g., "101" -> "Room 101", "02" -> "Room 02", "A-204" -> "Room A-204")
                if re.match(r"^([A-Za-z]-?)?\d{1,4}[A-Za-z]?$", raw_lbl):
                    display_name = f"Room {raw_lbl.upper()}"
                else:
                    display_name = " ".join(
                        w if (w.isupper() and len(w) <= 4) else w.capitalize()
                        for w in raw_lbl.split()
                    )[:38]
                kind, category, is_place = self._classify_blueprint_label(display_name)
                out.append({
                    "nx": round(float(m["cx"]), 4),
                    "ny": round(float(m["cy"]), 4),
                    "w": round(float(m["w"]), 4),
                    "h": round(float(m["h"]), 4),
                    "raw_text": raw_lbl,
                    "name": display_name,
                    "kind": kind,
                    "category": category,
                    "is_place": is_place,
                    "confidence": round(float(m["confidence"]), 3),
                })

            return out, orig_w, orig_h
        except Exception as exc:  # noqa: BLE001
            log.warning("Blueprint OCR extraction error: %s", exc)
            return [], orig_w, orig_h


ocr_service = OCRService()
