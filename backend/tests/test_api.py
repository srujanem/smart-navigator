from io import BytesIO
import time

from fastapi.testclient import TestClient
from PIL import Image

from app.config import ADMIN_EMAIL, ADMIN_PASSWORD
from app.main import app


def test_full_navigator_pipeline():
    test_slug = f"pipeline-test-{int(time.time() * 1000)}"
    headers: dict[str, str] = {}
    with TestClient(app) as client:
        try:
            # 1. Health & Admin Auth
            h = client.get("/api/health")
            assert h.status_code == 200
            assert h.json()["status"] == "ok"

            tok_res = client.post(
                "/api/auth/login",
                json={"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD},
            )
            assert tok_res.status_code == 200
            headers = {"Authorization": f"Bearer {tok_res.json()['token']}"}

            # 2. Create a clean multi-floor test venue (Ground + 1st Floor, Stairs + Lift)
            v_res = client.post(
                "/api/admin/venues",
                headers=headers,
                json={"name": "Pipeline Test Hostel", "slug": test_slug, "type": "campus"},
            )
            assert v_res.status_code == 200

            detail = client.get(f"/api/venues/{test_slug}").json()
            bldg = detail["buildings"][0]
            fl0 = bldg["floors"][0]

            fl1_res = client.post(
                f"/api/admin/venues/{test_slug}/floors",
                headers=headers,
                json={"building_id": bldg["id"], "level": 1, "name": "First Floor"},
            )
            assert fl1_res.status_code == 200
            fl1 = fl1_res.json()

            graph0 = client.get(f"/api/venues/{test_slug}/graph").json()
            entrance_id = graph0["nodes"][0]["id"]

            def add_node(floor_id: str, name: str, kind: str, x: float, y: float) -> str:
                r = client.post(
                    f"/api/admin/venues/{test_slug}/nodes",
                    headers=headers,
                    json={
                        "building_id": bldg["id"],
                        "floor_id": floor_id,
                        "name": name,
                        "kind": kind,
                        "x": x,
                        "y": y,
                        "is_place": kind != "corridor",
                        "auto_connect": False,
                    },
                )
                assert r.status_code == 200
                return r.json()["id"]

            def add_edge(src: str, dst: str, kind: str = "walk", accessible: bool = True) -> str:
                r = client.post(
                    f"/api/admin/venues/{test_slug}/edges",
                    headers=headers,
                    json={
                        "source": src,
                        "target": dst,
                        "kind": kind,
                        "accessible": accessible,
                        "stretcher_ok": accessible,
                    },
                )
                if r.status_code == 409:
                    g = client.get(f"/api/venues/{test_slug}/graph").json()
                    for e in g["edges"]:
                        if {e["source"], e["target"]} == {src, dst}:
                            return e["id"]
                assert r.status_code == 200
                return r.json()["id"]

            stairs0 = add_node(fl0["id"], "Stairs G", "stairs", 38.0, 22.0)
            lift0 = add_node(fl0["id"], "Lift G", "lift", 10.0, 22.0)
            stairs1 = add_node(fl1["id"], "Stairs 1F", "stairs", 38.0, 22.0)
            lift1 = add_node(fl1["id"], "Lift 1F", "lift", 10.0, 22.0)
            room201 = add_node(fl1["id"], "Room 201", "room", 38.0, 30.0)

            add_edge(entrance_id, stairs0, "walk", True)
            add_edge(entrance_id, lift0, "walk", True)
            stairs_edge_id = add_edge(stairs0, stairs1, "stairs", False)
            add_edge(lift0, lift1, "lift", True)
            add_edge(stairs1, room201, "walk", True)
            add_edge(lift1, room201, "walk", True)

            # 3. Search finds newly plotted room
            s_room = client.get(f"/api/venues/{test_slug}/search", params={"q": "Room 201"}).json()
            assert any(r["node_id"] == room201 for r in s_room["results"])

            # 4. Walk vs Wheelchair routing (wheelchair must use lift, never stairs)
            r_walk = client.post(
                f"/api/venues/{test_slug}/route",
                json={"from_node": entrance_id, "to_node": room201, "profile": "walk"},
            )
            assert r_walk.status_code == 200
            r_wheel = client.post(
                f"/api/venues/{test_slug}/route",
                json={"from_node": entrance_id, "to_node": room201, "profile": "wheelchair"},
            )
            assert r_wheel.status_code == 200
            assert lift0 in r_wheel.json()["path"] and stairs0 not in r_wheel.json()["path"]

            # 5. Quality Gate rejects solid-grey blurry image
            blurry_buf = BytesIO()
            Image.new("RGB", (300, 300), (120, 120, 120)).save(blurry_buf, format="JPEG")
            up_res = client.post(
                f"/api/admin/venues/{test_slug}/photos",
                headers=headers,
                data={"node_id": entrance_id},
                files=[("files", ("blurry.jpg", blurry_buf.getvalue(), "image/jpeg"))],
            )
            assert up_res.status_code == 200
            assert len(up_res.json()["rejected"]) == 1

            # 6. Live Closure detour: close stairs and verify route reroutes via lift
            cl = client.post(
                f"/api/admin/venues/{test_slug}/closures",
                headers=headers,
                json={"edge_id": stairs_edge_id, "reason": "Wet floor cleaning"},
            )
            assert cl.status_code == 200
            r_after = client.post(
                f"/api/venues/{test_slug}/route",
                json={"from_node": entrance_id, "to_node": room201, "profile": "walk"},
            ).json()
            assert r_after["closures_avoided"] >= 1
            assert lift0 in r_after["path"]
            client.delete(f"/api/admin/closures/{cl.json()['id']}", headers=headers)
        finally:
            if headers:
                client.delete(f"/api/admin/venues/{test_slug}", headers=headers)
