"""Browser e2e against the DEPLOYED app (bearer token, system Chrome).

    uv run --with playwright \
        python tests/e2e/deployed_e2e.py [--profile DEFAULT] [--app onhand-inventory-tracker] [--no-reset]
                                         [--shots-dir DIR] [--mask-map rules.json]

1. resets the demo data (admin API) unless --no-reset
2. visits every page: no console / page errors, no error boundary, a source pill — screenshots to docs/screenshots/
3. drives the whole loop through the UI: run the Indianapolis CRITICAL scenario → the email goes SENT through the
   Databricks SQL alert → submit the drafted request → approve (PO issued) → post the goods receipt → the alert
   resolves. Exits non-zero on the first failed check.

``--mask-map`` takes a JSON list of ``[regex, replacement]`` pairs applied to every visible text node, input value and
title before each screenshot (e.g. to replace the signed-in identity and workspace ids in shareable screenshots).
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
SHOTS = ROOT / "docs" / "screenshots"
PAGES = [("01-how-it-works", "/how-it-works"), ("02-control-tower", "/"), ("03-inventory", "/inventory"),
         ("04-position-detail", "/inventory/S-IND/M-3001"), ("05-alerts", "/alerts"),
         ("06-replenishment", "/replenishment"), ("07-email-outbox", "/notifications"), ("08-simulator", "/simulate"),
         ("09-settings", "/settings"), ("10-data-model", "/data-model")]


MASK_JS = """(rules) => {
  const res = rules.map(([p, r]) => [new RegExp(p, "g"), r]);
  const fix = (t) => res.reduce((acc, [re, r]) => acc.replace(re, r), t);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) { const v = fix(n.nodeValue); if (v !== n.nodeValue) n.nodeValue = v; }
  document.querySelectorAll("input, textarea").forEach((el) => { const v = fix(el.value); if (v !== el.value) el.value = v; });
  document.querySelectorAll("[title]").forEach((el) => el.setAttribute("title", fix(el.getAttribute("title"))));
  document.querySelectorAll("iframe").forEach((f) => { try { const d = f.contentDocument; if (!d) return;
    const w = d.createTreeWalker(d.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) { const v = fix(n.nodeValue); if (v !== n.nodeValue) n.nodeValue = v; } } catch (e) {} });
}"""


def cli(*args: str) -> dict:
    return json.loads(subprocess.check_output(["databricks", *args, "-o", "json"]))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--profile", default="DEFAULT")
    ap.add_argument("--app", default="onhand-inventory-tracker")
    ap.add_argument("--no-reset", action="store_true")
    ap.add_argument("--shots-dir", default=str(SHOTS))
    ap.add_argument("--mask-map", default=None)
    a = ap.parse_args()
    shots = Path(a.shots_dir)
    rules = json.loads(Path(a.mask_map).read_text()) if a.mask_map else []
    url = cli("apps", "get", a.app, "-p", a.profile)["url"].rstrip("/")
    token = cli("auth", "token", "-p", a.profile)["access_token"]
    host = urlparse(url).netloc
    auth = {"Authorization": f"Bearer {token}"}
    shots.mkdir(parents=True, exist_ok=True)
    checks: list[tuple[str, bool, str]] = []

    def check(name: str, ok: bool, detail: str = "") -> None:
        checks.append((name, ok, detail))
        print(("PASS " if ok else "FAIL ") + name + (f" — {detail}" if detail else ""), flush=True)
        if not ok:
            raise SystemExit(1)

    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome")
        ctx = browser.new_context(viewport={"width": 1600, "height": 1000})

        def route(r):
            headers = dict(r.request.headers)
            if urlparse(r.request.url).netloc == host:
                headers.update(auth)
            r.continue_(headers=headers)

        ctx.route("**/*", route)
        page = ctx.new_page()
        errors: list[str] = []
        page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))

        def shot(name: str) -> None:
            if rules:
                page.evaluate(MASK_JS, rules)
            page.screenshot(path=str(shots / f"{name}.png"))

        if not a.no_reset:
            r = page.request.post(f"{url}/api/demo/reset", headers=auth, data={"reason": "e2e baseline"})
            check("demo reset", r.status == 200, str(r.status))

        for name, path in PAGES:
            errors.clear()
            page.goto(url + path, wait_until="domcontentloaded")
            page.wait_for_load_state("networkidle", timeout=30000) if name != "10-data-model" else page.wait_for_timeout(4000)
            page.wait_for_timeout(1500)
            boundary = page.get_by_text("Something went wrong").count()
            shot(name)
            check(f"page {path}", not errors and boundary == 0, "; ".join(errors)[:300])

        # ---- the loop, through the UI
        errors.clear()
        page.goto(url + "/simulate", wait_until="domcontentloaded")
        card = page.locator('[data-testid=scenario-card][data-scenario="ind-stopper-lot-reject"]')
        expect(card).to_be_visible(timeout=30000)
        card.get_by_test_id("run-scenario").click()
        expect(page.get_by_test_id("run-position").first).to_be_visible(timeout=60000)
        statuses = page.locator("[data-testid=run-position]").evaluate_all("els => els.map(e => e.dataset.status)")
        shot("11-scenario-run")
        check("scenario breached the positions", any(s in ("CRITICAL", "STOCKOUT") for s in statuses), str(statuses))

        page.goto(url + "/notifications", wait_until="domcontentloaded")
        deadline = time.time() + 150
        sent = False
        while time.time() < deadline:
            data = page.request.get(f"{url}/api/notifications?limit=20", headers=auth).json()
            fresh = [n for n in data["rows"] if n["channel"] != "SEED" and n.get("site_id") == "S-IND"]
            if fresh and all(n["status"] in ("SENT", "SIMULATED", "FAILED") for n in fresh):
                sent = all(n["status"] == "SENT" for n in fresh)
                break
            time.sleep(5)
        page.reload(wait_until="domcontentloaded")
        page.wait_for_timeout(2500)
        shot("12-outbox-sent")
        kinds = sorted({n["kind"] for n in fresh}) if fresh else []
        check("stock emails SENT via Databricks SQL alert", sent and "ESCALATION" in kinds and "CRITICAL_STOCK" in kinds,
              json.dumps([(n["notification_id"], n["kind"], n["status"], n["error"]) for n in fresh])[:400])
        run_urls = {n["run_url"] for n in fresh if n.get("run_url")}
        check("each email links its job run", bool(run_urls), ", ".join(run_urls)[:200])

        page.goto(url + "/replenishment", wait_until="domcontentloaded")
        draft = page.locator('[data-testid=request-card][data-status=DRAFT]', has_text="stopper").first
        expect(draft).to_be_visible(timeout=30000)
        rno = draft.get_attribute("data-request")
        draft.get_by_test_id("req-submit").click()
        card = page.locator(f'[data-testid=request-card][data-request="{rno}"]').first
        expect(card).to_have_attribute("data-status", "SUBMITTED", timeout=30000)
        card.get_by_test_id("req-approve").click()
        page.get_by_test_id("approve-dialog-confirm").click()
        expect(card).to_have_attribute("data-status", "ORDERED", timeout=30000)
        po = card.get_by_test_id("po-number").inner_text()
        shot("13-request-ordered")
        check(f"{rno} approved, PO issued", po.strip().startswith("45"), po)
        card.get_by_test_id("req-receive").click()
        page.get_by_test_id("receive-confirm").click()
        page.wait_for_timeout(3000)
        r = page.request.get(f"{url}/api/requests?status=all", headers=auth).json()
        st = next(x["status"] for x in r["rows"] if x["request_no"] == rno)
        check(f"{rno} received", st == "RECEIVED", st)
        alerts = page.request.get(f"{url}/api/alerts?status=all", headers=auth).json()["rows"]
        al = next(x for x in alerts if x["request"] and x["request"]["request_no"] == rno)
        check(f"{al['alert_no']} resolved by the receipt", al["status"] == "RESOLVED", al["status"])
        page.goto(url + "/alerts?status=all", wait_until="domcontentloaded")
        page.wait_for_timeout(2500)
        shot("14-alerts-after-receipt")
        check("no console errors during the loop", not errors, "; ".join(errors)[:300])
        browser.close()
    print(f"\n{sum(1 for c in checks if c[1])}/{len(checks)} checks passed — screenshots in {shots}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
