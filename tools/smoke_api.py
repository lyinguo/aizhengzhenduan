#!/usr/bin/env python3
"""部署后端到端冒烟测试：门户、瓦片、叠加层、解读、后台、训练台与任务队列。

    python tools/smoke_api.py --base http://127.0.0.1:8000
    python tools/smoke_api.py --base http://localhost:8080 --with-worker

--with-worker 需要后端 worker 正在运行（会真的提交一次训练与一次分析任务）。
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import sys
import time
import urllib.error
import urllib.request
from typing import Any

RESULTS: list[tuple[str, bool, str]] = []


def request(
    base: str,
    path: str,
    *,
    method: str = "GET",
    token: str | None = None,
    body: Any = None,
    raw: bool = False,
) -> tuple[int, Any]:
    url = f"{base}{path}"
    data = None
    headers = {}
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            payload = resp.read()
            if raw:
                return resp.status, payload
            content_type = resp.headers.get("content-type", "")
            if "application/json" in content_type:
                return resp.status, json.loads(payload)
            return resp.status, payload
    except urllib.error.HTTPError as exc:
        payload = exc.read()
        try:
            return exc.code, json.loads(payload)
        except Exception:  # noqa: BLE001
            return exc.code, payload


def check(name: str, ok: bool, detail: str = "") -> None:
    RESULTS.append((name, ok, detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}{' — ' + detail if detail else ''}")


def main() -> int:
    parser = argparse.ArgumentParser(description="端到端冒烟测试")
    parser.add_argument("--base", default="http://127.0.0.1:8000")
    parser.add_argument("--username", default="admin")
    parser.add_argument("--password", default="Lamina@2026")
    parser.add_argument("--with-worker", action="store_true", help="提交真实训练与分析任务")
    args = parser.parse_args()
    base = args.base.rstrip("/")
    api = f"{base}/api/v1"

    status, health = request(base, "/health/live")
    check("健康检查", status == 200, str(health))

    status, login = request(
        api, "/auth/login", method="POST", body={"username": args.username, "password": args.password}
    )
    token = login.get("access_token") if isinstance(login, dict) else None
    check("登录", status == 200 and bool(token), f"status={status}")
    if not token:
        return 1

    status, _ = request(api, "/portal")
    check("未登录拒绝访问门户", status == 401, f"status={status}")
    status, portal = request(api, "/portal", token=token)
    check(
        "门户内容",
        status == 200 and len(portal.get("organs", [])) > 0 and len(portal.get("showcase_models", [])) > 0,
        f"organs={len(portal.get('organs', []))} models={len(portal.get('showcase_models', []))}",
    )

    demo = (portal.get("demo_slides") or [{}])[0]
    slide_id = demo.get("slide_id")
    check("演示切片", bool(slide_id), str(slide_id))
    if not slide_id:
        return 1

    status, detail = request(api, f"/portal/demo/slides/{slide_id}", token=token)
    results = detail.get("results", []) if isinstance(detail, dict) else []
    check(
        "演示结果",
        status == 200 and len(results) >= 3,
        f"results={len(results)} kinds={[r.get('kind') for r in results]}",
    )

    status, dzi = request(api, f"/portal/demo/slides/{slide_id}/dzi", token=token, raw=True)
    check("DZI 描述", status == 200 and b"<Image" in dzi, f"{len(dzi)} bytes")

    status, tile = request(api, f"/portal/demo/slides/{slide_id}/tiles/12/0_0.jpg", token=token, raw=True)
    check("原图瓦片", status == 200 and len(tile) > 500, f"{len(tile)} bytes")

    overlay_job = next((r for r in results if r.get("overlay")), None)
    if overlay_job:
        ov = overlay_job["overlay"]
        z = ov["max_level"]
        status, png = request(api, f"/portal/demo/jobs/{overlay_job['job_id']}/overlay/{z}/0_0.png", token=token, raw=True)
        check("叠加层瓦片", status == 200 and len(png) > 100, f"{len(png)} bytes")
    else:
        check("叠加层瓦片", False, "没有带叠加层的结果")

    vector_job = next((r for r in results if r.get("vector")), None)
    if vector_job:
        status, vector = request(api, f"/portal/demo/jobs/{vector_job['job_id']}/vector", token=token)
        count = len(vector.get("instances", [])) or len(vector.get("matches", []))
        check("矢量产物", status == 200 and count > 0, f"条目={count}")
    else:
        check("矢量产物", False, "没有矢量结果")

    status, interpret = request(
        api, f"/portal/demo/slides/{slide_id}/interpret", token=token, method="POST", body={"job_ids": []}
    )
    check(
        "AI 辅助解读",
        status == 200 and len(interpret.get("findings", [])) > 0,
        f"findings={len(interpret.get('findings', []))}",
    )

    status, overview = request(api, "/admin/overview", token=token)
    check("后台总览", status == 200 and overview.get("slides", 0) > 0, json.dumps(overview, ensure_ascii=False)[:120])

    status, datasets = request(api, "/datasets", token=token)
    items = datasets.get("items", []) if isinstance(datasets, dict) else []
    check("数据集", status == 200 and len(items) > 0, f"count={len(items)}")

    status, models = request(api, "/models", token=token)
    model_items = models.get("items", []) if isinstance(models, dict) else []
    check("模型注册表", status == 200 and len(model_items) > 0, f"count={len(model_items)}")

    status, deployments = request(api, "/models/deployments", token=token)
    dep_items = deployments.get("items", []) if isinstance(deployments, dict) else []
    healthy = next((d for d in dep_items if d.get("state") == "healthy"), None)
    check("推理服务", status == 200 and healthy is not None, f"deployments={len(dep_items)}")

    if healthy:
        # 用一张纯色图测试在线推理
        from PIL import Image  # 仅在需要时导入

        buf = io.BytesIO()
        Image.new("RGB", (64, 64), (200, 150, 196)).save(buf, format="PNG")
        image_b64 = base64.b64encode(buf.getvalue()).decode()
        status, pred = request(
            api,
            f"/models/deployments/{healthy['id']}/predict",
            method="POST",
            token=token,
            body={"images": [image_b64]},
        )
        ok = status == 200 and bool(pred.get("results"))
        check("在线推理", ok, json.dumps(pred, ensure_ascii=False)[:160] if ok else str(pred)[:160])

    if args.with_worker:
        dataset_id = items[0]["id"] if items else None
        trainable = next((m for m in model_items if m.get("trainable")), None)
        if dataset_id and trainable:
            status, run = request(
                api,
                "/models/training-runs",
                method="POST",
                token=token,
                body={
                    "name": "冒烟测试训练",
                    "dataset_id": dataset_id,
                    "model_id": trainable["id"],
                    "config": {"epochs": 1, "batch_size": 8, "device": "cpu"},
                },
            )
            run_id = run.get("id") if isinstance(run, dict) else None
            check("提交训练", status in (200, 202) and bool(run_id), str(run)[:160])
            if run_id:
                deadline = time.time() + 900
                state = "queued"
                while time.time() < deadline:
                    _, detail_run = request(api, f"/models/training-runs/{run_id}", token=token)
                    state = detail_run.get("state", state)
                    if state in {"succeeded", "failed", "canceled"}:
                        break
                    time.sleep(5)
                check("训练完成", state == "succeeded", f"state={state}")
                if state == "succeeded":
                    _, detail_run = request(api, f"/models/training-runs/{run_id}", token=token)
                    metrics = detail_run.get("metrics") or {}
                    check(
                        "训练指标",
                        bool(metrics.get("test", {}).get("accuracy") is not None),
                        json.dumps(metrics.get("test", {}), ensure_ascii=False)[:120],
                    )

        status, projects = request(api, "/projects", token=token)
        project_items = projects.get("items") or []
        # 选择包含切片的项目（演示切片位于演示项目）
        project = next((p for p in project_items if p.get("slide_count", 0) > 0), project_items[0] if project_items else {})
        project_id = project.get("id")
        if project_id and slide_id:
            status, job = request(
                api,
                f"/projects/{project_id}/slides/{slide_id}/jobs",
                method="POST",
                token=token,
                body={
                    "kind": "tissue_mask",
                    "scope": {
                        "type": "rect",
                        "geometry": {"min_x": 500, "min_y": 500, "max_x": 1500, "max_y": 1500},
                    },
                },
            )
            job_id = job.get("id") if isinstance(job, dict) else None
            check("提交分析任务", status in (200, 202) and bool(job_id), str(job)[:160])
            if job_id:
                deadline = time.time() + 600
                state = "queued"
                while time.time() < deadline:
                    _, job_detail = request(api, f"/projects/{project_id}/jobs/{job_id}", token=token)
                    state = job_detail.get("state", state)
                    if state in {"succeeded", "failed", "canceled"}:
                        break
                    time.sleep(3)
                check("分析任务完成", state == "succeeded", f"state={state}")
                if state == "succeeded":
                    _, result = request(api, f"/projects/{project_id}/jobs/{job_id}/result", token=token)
                    summary = result.get("summary") or {}
                    check(
                        "任务结果",
                        summary.get("coverage") is not None,
                        f"coverage={summary.get('coverage')}",
                    )

    status, _ = request(api, "/auth/logout", token=token, method="POST")
    check("退出登录", status == 200, f"status={status}")
    status, _ = request(api, "/auth/me", token=token)
    check("退出后会话失效", status == 401, f"status={status}")
    failed = [name for name, ok, _ in RESULTS if not ok]
    print(f"\n通过 {len(RESULTS) - len(failed)}/{len(RESULTS)}")
    if failed:
        print("失败项：" + ", ".join(failed))
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
