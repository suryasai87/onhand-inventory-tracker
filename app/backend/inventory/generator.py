"""Deterministic synthetic manufacturing network (100% synthetic; no customer data).

``generate(anchor)`` returns every Lakebase table as a list of dict rows, relative to ``anchor`` (the seed time),
so the demo always looks current. It is used to seed Lakebase and, unchanged, as the labelled synthetic read tier.

How the history is built (per position, deterministic RNG):

1. Thresholds come from the average daily usage (ADU), the supplier lead time and the ABC class:
   safety stock = ADU × safety days (A 10 · B 7 · C 5), reorder point = ADU × lead time + safety stock,
   max = reorder point + ADU × review days (A 21 · B 28 · C 35), all rounded up to the order multiple.
2. The **end state is chosen first** (most positions healthy, a few planted breaches, a few just above the
   reorder point for the plant-floor scenarios), then 60 days of daily goods issues are generated *backwards*:
   whenever the level walking back in time would exceed the max, a goods receipt (order-up-to) is placed there.
   Walking forward this is the familiar saw-tooth: stock decays, crosses the reorder point (alert + request),
   a PO is received, stock recovers (alert resolved).
3. A forward pass over that ledger writes the movements (with ``on_hand_after``), the historical alerts,
   requests and seeded (never delivered) notifications.
"""
from __future__ import annotations

import datetime as dt
import math
import random
from typing import Any

from backend.inventory import rules

HISTORY_DAYS = 60
SEED = 20261209

SITES = [
    # site_id, code, name, city, country, type, tz, weekend factor
    ("S-RAL", "RAL", "Raleigh Oral Solids", "Raleigh, NC", "United States", "Oral solid dose", "America/New_York", 0.35),
    ("S-IND", "IND", "Indianapolis Sterile Fill-Finish", "Indianapolis, IN", "United States", "Sterile fill-finish", "America/Indiana/Indianapolis", 0.5),
    ("S-CRK", "CRK", "Cork API Synthesis", "Cork", "Ireland", "API synthesis", "Europe/Dublin", 0.8),
    ("S-TUA", "TUA", "Tuas Biologics", "Singapore", "Singapore", "Biologics drug substance", "Asia/Singapore", 0.9),
    ("S-JUN", "JUN", "Juncos Device Assembly", "Juncos", "Puerto Rico", "Device assembly", "America/Puerto_Rico", 0.3),
    ("S-PNQ", "PNQ", "Pune Packaging Hub", "Pune", "India", "Packaging & labeling", "Asia/Kolkata", 0.4),
]

SUPPLIERS = [
    ("SUP-MRX", "Meridian Excipients GmbH", "Germany", 21),
    ("SUP-PGW", "Pacific Glassworks Co.", "United States", 28),
    ("SUP-HFC", "Helios Fine Chemicals", "India", 35),
    ("SUP-NEL", "Nordic Elastomers AB", "Sweden", 24),
    ("SUP-SPS", "Sterifil Process Solutions", "France", 14),
    ("SUP-CBP", "Cascade Bioprocess Inc.", "United States", 30),
    ("SUP-APP", "Arcadia Print & Pack", "India", 10),
    ("SUP-PTP", "Precision Tooling Partners", "United States", 42),
    ("SUP-CLS", "Cleanline Supplies Ltd", "United Kingdom", 7),
    ("SUP-MDC", "Molded Device Components SA", "Mexico", 18),
]

# material_id, sku, description, category, uom, unit_cost, criticality, gmp, supplier, order multiple
MATERIALS = [
    ("M-1001", "100045871", "Metformin HCl API", "API", "kg", 38.0, "A", True, "SUP-HFC", 25),
    ("M-1002", "100045912", "Atorvastatin calcium API", "API", "kg", 410.0, "A", True, "SUP-HFC", 5),
    ("M-1003", "100051220", "Key starting material KSM-7 (chiral amine)", "API", "kg", 220.0, "A", True, "SUP-HFC", 25),
    ("M-1004", "100051231", "Palladium on carbon 10% catalyst", "Process consumable", "kg", 5200.0, "A", True, "SUP-SPS", 1),
    ("M-1005", "100051248", "Toluene, process solvent", "Process consumable", "L", 3.2, "B", True, "SUP-HFC", 200),
    ("M-2001", "200012004", "Microcrystalline cellulose PH-102", "Excipient", "kg", 6.5, "B", True, "SUP-MRX", 25),
    ("M-2002", "200012011", "Lactose monohydrate", "Excipient", "kg", 4.2, "B", True, "SUP-MRX", 25),
    ("M-2003", "200012027", "Magnesium stearate", "Excipient", "kg", 18.0, "B", True, "SUP-MRX", 5),
    ("M-2004", "200012035", "Croscarmellose sodium", "Excipient", "kg", 22.0, "B", True, "SUP-MRX", 5),
    ("M-2005", "200012042", "Film coating system, white", "Excipient", "kg", 45.0, "B", True, "SUP-MRX", 5),
    ("M-2006", "200012058", "Polysorbate 80 (low peroxide)", "Excipient", "kg", 96.0, "A", True, "SUP-CBP", 1),
    ("M-3001", "300077120", "2R Type I glass vial", "Primary packaging", "EA", 0.21, "A", True, "SUP-PGW", 10000),
    ("M-3002", "300077138", "13 mm bromobutyl stopper", "Primary packaging", "EA", 0.06, "A", True, "SUP-NEL", 20000),
    ("M-3003", "300077145", "13 mm flip-off aluminium seal", "Primary packaging", "EA", 0.03, "B", True, "SUP-NEL", 20000),
    ("M-3004", "300077153", "60 cc HDPE bottle with CR cap", "Primary packaging", "EA", 0.12, "B", True, "SUP-PGW", 5000),
    ("M-3005", "300077161", "PVC/PVDC blister film", "Primary packaging", "roll", 310.0, "B", True, "SUP-APP", 1),
    ("M-3006", "300077179", "Aluminium lidding foil", "Primary packaging", "roll", 280.0, "B", True, "SUP-APP", 1),
    ("M-3007", "300077186", "1 mL staked-needle syringe, 27G", "Primary packaging", "EA", 0.95, "A", True, "SUP-PGW", 2000),
    ("M-4001", "400033017", "Folding carton", "Secondary packaging", "EA", 0.08, "C", False, "SUP-APP", 5000),
    ("M-4002", "400033024", "Patient information leaflet", "Secondary packaging", "EA", 0.02, "C", False, "SUP-APP", 10000),
    ("M-4003", "400033032", "Corrugated shipper case", "Secondary packaging", "EA", 0.9, "C", False, "SUP-APP", 200),
    ("M-4004", "400033040", "Device instructions-for-use leaflet", "Secondary packaging", "EA", 0.03, "C", False, "SUP-APP", 10000),
    ("M-5001", "500090011", "0.22 µm sterilizing-grade filter capsule", "Process consumable", "EA", 420.0, "A", True, "SUP-SPS", 6),
    ("M-5002", "500090028", "CD CHO cell culture medium (powder)", "Process consumable", "kg", 1150.0, "A", True, "SUP-CBP", 10),
    ("M-5003", "500090036", "Protein A chromatography resin", "Process consumable", "L", 14500.0, "A", True, "SUP-CBP", 1),
    ("M-5004", "500090043", "200 L single-use bioreactor bag", "Process consumable", "EA", 3900.0, "A", True, "SUP-CBP", 1),
    ("M-5005", "500090051", "Cleanroom nitrile gloves (box of 100)", "Process consumable", "box", 14.0, "C", False, "SUP-CLS", 50),
    ("M-5006", "500090068", "Sterile 70% IPA wipes (pack)", "Process consumable", "pack", 6.0, "C", False, "SUP-CLS", 100),
    ("M-6001", "600012003", "Tablet press B-tooling punch set", "MRO spare", "EA", 2400.0, "B", False, "SUP-PTP", 1),
    ("M-6002", "600012010", "Filling needle assembly", "MRO spare", "EA", 780.0, "B", False, "SUP-PTP", 1),
    ("M-6003", "600012028", "Ultrasonic welding horn", "MRO spare", "EA", 3100.0, "B", False, "SUP-PTP", 1),
    ("M-7001", "700045019", "Auto-injector polycarbonate housing", "Primary packaging", "EA", 1.8, "A", True, "SUP-MDC", 2000),
    ("M-7002", "700045026", "Auto-injector drive spring", "Primary packaging", "EA", 0.35, "A", True, "SUP-MDC", 10000),
]

# site_id, material_id, ADU, storage location
POSITIONS = [
    ("S-RAL", "M-1001", 210.0, "RAL-WH1-A01"), ("S-RAL", "M-1002", 6.0, "RAL-WH1-A02"),
    ("S-RAL", "M-2001", 160.0, "RAL-WH1-B01"), ("S-RAL", "M-2002", 120.0, "RAL-WH1-B02"),
    ("S-RAL", "M-2003", 4.0, "RAL-WH1-B03"), ("S-RAL", "M-2004", 9.0, "RAL-WH1-B04"),
    ("S-RAL", "M-2005", 12.0, "RAL-WH1-B05"), ("S-RAL", "M-3004", 38000.0, "RAL-WH2-C01"),
    ("S-RAL", "M-4001", 40000.0, "RAL-WH2-D01"), ("S-RAL", "M-4002", 40000.0, "RAL-WH2-D02"),
    ("S-RAL", "M-6001", 0.05, "RAL-MRO-01"), ("S-RAL", "M-5005", 30.0, "RAL-CR-01"),
    ("S-RAL", "M-5006", 60.0, "RAL-CR-02"),
    ("S-IND", "M-3001", 42000.0, "IND-WH1-A01"), ("S-IND", "M-3002", 43000.0, "IND-WH1-A02"),
    ("S-IND", "M-3003", 43000.0, "IND-WH1-A03"), ("S-IND", "M-5001", 6.0, "IND-CR-01"),
    ("S-IND", "M-6002", 0.2, "IND-MRO-01"), ("S-IND", "M-5005", 45.0, "IND-CR-02"),
    ("S-IND", "M-5006", 90.0, "IND-CR-03"), ("S-IND", "M-4001", 9000.0, "IND-WH2-D01"),
    ("S-IND", "M-4002", 9000.0, "IND-WH2-D02"),
    ("S-CRK", "M-1003", 140.0, "CRK-WH1-A01"), ("S-CRK", "M-1005", 1800.0, "CRK-TF-01"),
    ("S-CRK", "M-1004", 0.5, "CRK-CAGE-01"), ("S-CRK", "M-5001", 2.0, "CRK-CR-01"),
    ("S-CRK", "M-5005", 20.0, "CRK-CR-02"), ("S-CRK", "M-5006", 30.0, "CRK-CR-03"),
    ("S-TUA", "M-5002", 18.0, "TUA-CS-01"), ("S-TUA", "M-5003", 0.6, "TUA-CS-02"),
    ("S-TUA", "M-5004", 0.35, "TUA-WH1-A01"), ("S-TUA", "M-5001", 4.0, "TUA-CR-01"),
    ("S-TUA", "M-2006", 1.2, "TUA-CS-03"), ("S-TUA", "M-5005", 35.0, "TUA-CR-02"),
    ("S-TUA", "M-5006", 70.0, "TUA-CR-03"),
    ("S-JUN", "M-7001", 24000.0, "JUN-WH1-A01"), ("S-JUN", "M-7002", 24500.0, "JUN-WH1-A02"),
    ("S-JUN", "M-3007", 24000.0, "JUN-CS-01"), ("S-JUN", "M-4004", 24000.0, "JUN-WH2-D01"),
    ("S-JUN", "M-6003", 0.03, "JUN-MRO-01"), ("S-JUN", "M-4001", 12000.0, "JUN-WH2-D02"),
    ("S-JUN", "M-5005", 25.0, "JUN-CR-01"),
    ("S-PNQ", "M-3005", 9.0, "PNQ-WH1-A01"), ("S-PNQ", "M-3006", 7.0, "PNQ-WH1-A02"),
    ("S-PNQ", "M-4001", 60000.0, "PNQ-WH2-B01"), ("S-PNQ", "M-4002", 60000.0, "PNQ-WH2-B02"),
    ("S-PNQ", "M-4003", 900.0, "PNQ-WH2-B03"), ("S-PNQ", "M-5005", 20.0, "PNQ-CR-01"),
]

# contact_id, full name, title  (emails are <first>.<last>@example.com — a reserved, never-delivered domain)
CONTACTS = [
    ("C-01", "Priya Natarajan", "Inventory Planner, Raleigh"), ("C-02", "Marcus Bell", "Supply Chain Manager, Raleigh"),
    ("C-03", "Dana Whitfield", "Site Director, Raleigh"), ("C-04", "Owen Gallagher", "API Materials Planner, Raleigh"),
    ("C-05", "Sofia Alvarez", "Inventory Planner, Indianapolis"), ("C-06", "Kenji Watanabe", "Supply Chain Manager, Indianapolis"),
    ("C-07", "Rachel Okafor", "Site Director, Indianapolis"), ("C-08", "Liam Brennan", "Packaging Components Planner, Indianapolis"),
    ("C-09", "Aoife Murphy", "Inventory Planner, Cork"), ("C-10", "Declan Byrne", "Supply Chain Manager, Cork"),
    ("C-11", "Niamh O'Sullivan", "Site Director, Cork"),
    ("C-12", "Wei Ling Tan", "Inventory Planner, Tuas"), ("C-13", "Arjun Mehta", "Supply Chain Manager, Tuas"),
    ("C-14", "Hui Min Lim", "Site Director, Tuas"), ("C-15", "Farah Rahman", "Bioprocess Consumables Lead, Tuas"),
    ("C-16", "Carmen Rivera", "Inventory Planner, Juncos"), ("C-17", "Luis Ortega", "Supply Chain Manager, Juncos"),
    ("C-18", "Isabel Santiago", "Site Director, Juncos"),
    ("C-19", "Rohan Kulkarni", "Inventory Planner, Pune"), ("C-20", "Sneha Deshpande", "Supply Chain Manager, Pune"),
    ("C-21", "Vikram Iyer", "Site Director, Pune"),
]

# site defaults (category '*'): owner, approver, escalation — plus category overrides
SITE_ROLES = {
    "S-RAL": ("C-01", "C-02", "C-03"), "S-IND": ("C-05", "C-06", "C-07"), "S-CRK": ("C-09", "C-10", "C-11"),
    "S-TUA": ("C-12", "C-13", "C-14"), "S-JUN": ("C-16", "C-17", "C-18"), "S-PNQ": ("C-19", "C-20", "C-21"),
}
CATEGORY_OWNERS = [
    ("S-RAL", "API", "C-04"), ("S-IND", "Primary packaging", "C-08"), ("S-TUA", "Process consumable", "C-15"),
]

# Planted end states (status, usable as a fraction of the threshold, mode, request status, alert status, eta days)
PLANTED: dict[tuple[str, str], dict[str, Any]] = {
    ("S-IND", "M-3001"): {"status": "CRITICAL", "of": "ss", "frac": 0.55, "mode": "SUGGEST", "request": "ORDERED", "alert": "ACKNOWLEDGED", "eta": 2},
    ("S-RAL", "M-2001"): {"status": "LOW", "of": "rop", "frac": 0.78, "mode": "AUTO_SUBMIT", "request": "SUBMITTED", "alert": "OPEN"},
    ("S-TUA", "M-5003"): {"status": "LOW", "of": "rop", "frac": 0.8, "mode": "SUGGEST", "request": "DRAFT", "alert": "OPEN"},
    ("S-CRK", "M-1004"): {"status": "CRITICAL", "of": "ss", "frac": 0.6, "mode": "NOTIFY_ONLY", "request": None, "alert": "OPEN"},
    ("S-JUN", "M-7002"): {"status": "LOW", "of": "rop", "frac": 0.72, "mode": "SUGGEST", "request": "ORDERED", "alert": "ACKNOWLEDGED", "eta": 4},
    ("S-PNQ", "M-5005"): {"status": "STOCKOUT", "of": "ss", "frac": 0.0, "mode": "AUTO_SUBMIT", "request": "SUBMITTED", "alert": "OPEN"},
}
# Just above the reorder point: the plant-floor scenarios push these below it.
NEAR_THRESHOLD = {
    ("S-RAL", "M-1001"), ("S-RAL", "M-2003"), ("S-RAL", "M-3004"), ("S-RAL", "M-2005"),
    ("S-IND", "M-3002"), ("S-IND", "M-5001"), ("S-TUA", "M-5004"), ("S-TUA", "M-5002"),
    ("S-JUN", "M-7001"), ("S-JUN", "M-3007"), ("S-PNQ", "M-3005"), ("S-PNQ", "M-4001"), ("S-CRK", "M-1003"),
}
OVERSTOCK = {("S-JUN", "M-4004"), ("S-CRK", "M-1005")}
ALLOCATED_FRAC = {("S-RAL", "M-1002"): 0.12, ("S-IND", "M-3003"): 0.08, ("S-TUA", "M-2006"): 0.1, ("S-PNQ", "M-3006"): 0.06}
QUARANTINE = {("S-TUA", "M-5002"): 40.0, ("S-RAL", "M-2002"): 500.0}
MODE_BY_CRITICALITY = {"A": "SUGGEST", "B": "SUGGEST", "C": "AUTO_SUBMIT"}
NOTIFY_ONLY = {("S-RAL", "M-6001"), ("S-IND", "M-6002"), ("S-JUN", "M-6003")}   # MRO spares: maintenance raises
SAFETY_DAYS = {"A": 10, "B": 7, "C": 5}
REVIEW_DAYS = {"A": 21, "B": 28, "C": 35}

SCENARIOS = [
    {"scenario_id": "ral-metformin-campaign", "site_id": "S-RAL", "severity": "LOW",
     "title": "Raleigh · Metformin 500 mg campaign",
     "description": "A 2.4 M-tablet campaign is released to the floor: MES issues API, excipients and bottles to the work order.",
     "lines": ["M-1001", "M-2003", "M-2005", "M-3004"]},
    {"scenario_id": "ind-stopper-lot-reject", "site_id": "S-IND", "severity": "CRITICAL", "movement_type": "ADJUSTMENT",
     "title": "Indianapolis · QC rejects a stopper lot",
     "description": "Incoming QC rejects a bromobutyl stopper lot and a filter batch fails integrity testing; both are "
                    "written off, dropping usable stock below safety stock.",
     "lines": ["M-3002", "M-5001"]},
    {"scenario_id": "tua-seed-train-rerun", "site_id": "S-TUA", "severity": "LOW",
     "title": "Tuas · Seed-train re-run after a bioreactor contamination",
     "description": "A 200 L bag is lost to contamination; the seed train restarts and consumes media and bags.",
     "lines": ["M-5004", "M-5002"]},
    {"scenario_id": "jun-autoinjector-rush", "site_id": "S-JUN", "severity": "LOW",
     "title": "Juncos · Auto-injector rush order",
     "description": "A tender order pulls housings and syringes forward by a week.",
     "lines": ["M-7001", "M-3007"]},
    {"scenario_id": "pnq-tender-pack", "site_id": "S-PNQ", "severity": "LOW",
     "title": "Pune · Tender pack run",
     "description": "A government tender pack run consumes blister film and cartons ahead of plan.",
     "lines": ["M-3005", "M-4001"]},
    {"scenario_id": "crk-ksm-charge", "site_id": "S-CRK", "severity": "LOW",
     "title": "Cork · Extra KSM-7 charge",
     "description": "A yield shortfall in step 3 needs an extra charge of the key starting material.",
     "lines": ["M-1003"]},
]


def email_for(full_name: str) -> str:
    parts = [p for p in "".join(ch for ch in full_name.lower() if ch.isalpha() or ch == " ").split() if p]
    return f"{parts[0]}.{parts[-1]}@example.com"


def _nice(qty: float, multiple: float) -> float:
    return rules.round_up(qty, multiple) if qty > 0 else 0.0


def thresholds_for(adu: float, lead_time: int, criticality: str, multiple: float) -> dict[str, float]:
    ss = max(_nice(adu * SAFETY_DAYS[criticality], multiple), multiple if multiple >= 1 else 1.0)
    rop = max(_nice(adu * lead_time + ss, multiple), ss + multiple)
    mx = max(_nice(rop + adu * REVIEW_DAYS[criticality], multiple), rop + multiple)
    moq = multiple * (2 if multiple >= 1000 else 1)
    return {"safety_stock": ss, "reorder_point": rop, "max_level": mx, "min_order_qty": moq, "order_multiple": float(multiple)}


def _ts(day: dt.date, hour: float) -> dt.datetime:
    h = int(hour)
    m = int((hour - h) * 60)
    return dt.datetime(day.year, day.month, day.day, h, m, tzinfo=dt.timezone.utc)


def _daily_issue(rng: random.Random, adu: float, day: dt.date, weekend: float, multiple: float) -> float:
    factor = weekend if day.weekday() >= 5 else 1.0
    if adu < 1.0:   # slow movers: whole units, Bernoulli
        return 1.0 if rng.random() < adu * factor else 0.0
    q = adu * factor * rng.lognormvariate(0.0, 0.22)
    step = 1.0 if multiple < 100 else 10.0 ** max(0, int(math.log10(adu)) - 2)
    return max(0.0, round(q / step) * step)


def generate(anchor: dt.datetime | None = None) -> dict[str, list[dict]]:
    now = (anchor or dt.datetime.now(dt.timezone.utc)).astimezone(dt.timezone.utc).replace(microsecond=0)
    today = now.date()
    rng = random.Random(SEED)

    sites = [{"site_id": s, "site_code": c, "name": n, "city": ci, "country": co, "site_type": t, "timezone": tz}
             for s, c, n, ci, co, t, tz, _ in SITES]
    weekend = {s[0]: s[7] for s in SITES}
    suppliers = [{"supplier_id": i, "name": n, "country": c, "lead_time_days": lt,
                  "contact_email": "orders." + i.split("-")[1].lower() + "@example.com"} for i, n, c, lt in SUPPLIERS]
    lead = {i: lt for i, _, _, lt in SUPPLIERS}
    materials = [{"material_id": m, "sku": sku, "description": d, "category": cat, "uom": u, "unit_cost": cost,
                  "criticality": cr, "gmp_critical": gmp, "default_supplier_id": sup}
                 for m, sku, d, cat, u, cost, cr, gmp, sup, _ in MATERIALS]
    mat = {m["material_id"]: m for m in materials}
    multiple = {m[0]: float(m[9]) for m in MATERIALS}
    contacts = [{"contact_id": cid, "full_name": n, "email": email_for(n), "title": t, "phone": None, "active": True,
                 "updated_by": "seed", "updated_at": now} for cid, n, t in CONTACTS]
    by_contact = {c["contact_id"]: c for c in contacts}
    responsibilities = []
    for site_id, (owner, approver, esc) in SITE_ROLES.items():
        for resp, cid in (("ALERT_OWNER", owner), ("APPROVER", approver), ("ESCALATION", esc)):
            responsibilities.append({"site_id": site_id, "category": "*", "responsibility": resp, "contact_id": cid,
                                     "updated_by": "seed", "updated_at": now})
    for site_id, cat, cid in CATEGORY_OWNERS:
        responsibilities.append({"site_id": site_id, "category": cat, "responsibility": "ALERT_OWNER", "contact_id": cid,
                                 "updated_by": "seed", "updated_at": now})

    def owner_of(site_id: str, category: str, resp: str = "ALERT_OWNER") -> dict:
        for r in responsibilities:
            if r["site_id"] == site_id and r["category"] == category and r["responsibility"] == resp:
                return by_contact[r["contact_id"]]
        for r in responsibilities:
            if r["site_id"] == site_id and r["category"] == "*" and r["responsibility"] == resp:
                return by_contact[r["contact_id"]]
        raise KeyError((site_id, category, resp))

    positions, thresholds, movements = [], [], []
    alerts, requests, notifications, activity = [], [], [], []
    seq = {"alert": 2001, "request": 10001, "notification": 30001, "po": 4500012001}

    def next_id(kind: str, prefix: str) -> str:
        v = seq[kind]
        seq[kind] += 1
        return f"{prefix}{v}"

    def event(at, kind, title, detail, severity, entity, entity_id, site_id, material_id, actor="tracker"):
        activity.append({"occurred_at": at, "kind": kind, "title": title, "detail": detail, "actor": actor,
                         "severity": severity, "entity": entity, "entity_id": entity_id, "site_id": site_id,
                         "material_id": material_id})

    def seed_note(at, kind, contact, site_id, material_id, alert_id, request_id, subject):
        notifications.append({
            "notification_id": next_id("notification", "EM-"), "kind": kind,
            "channel_group": "stock" if kind in ("LOW_STOCK", "CRITICAL_STOCK", "STOCKOUT", "ESCALATION") else "replenishment",
            "status": "SIMULATED", "channel": "SEED", "subject": subject,
            "body_html": f"<p>{subject}</p><p><em>Seeded history — this email was never delivered.</em></p>",
            "intended_recipient": contact["email"], "intended_name": contact["full_name"], "delivered_to": None,
            "reason": "Seeded history (not delivered)", "site_id": site_id, "material_id": material_id,
            "alert_id": alert_id, "request_id": request_id, "batch_id": None, "job_run_id": None, "run_url": None,
            "error": None, "attempts": 0, "dispatch_after": at, "created_at": at, "sent_at": at,
            "row_event": "", "row_site": "", "row_material": "", "row_stock": "", "row_threshold": "", "row_cover": "",
            "row_request": "", "row_link": ""})

    site_name = {s["site_id"]: s["name"] for s in sites}

    for site_id, material_id, adu, loc in POSITIONS:
        m = mat[material_id]
        key = (site_id, material_id)
        lt = lead[m["default_supplier_id"]]
        th = thresholds_for(adu, lt, m["criticality"], multiple[material_id])
        ss, rop, mx = th["safety_stock"], th["reorder_point"], th["max_level"]
        plant = PLANTED.get(key)
        mode = (plant or {}).get("mode") or ("NOTIFY_ONLY" if key in NOTIFY_ONLY else MODE_BY_CRITICALITY[m["criticality"]])
        alloc_frac = ALLOCATED_FRAC.get(key, 0.0)

        # 1. end state (usable)
        if plant:
            base = ss if plant["of"] == "ss" else rop
            usable_end = math.floor(base * plant["frac"])
            if plant["status"] == "CRITICAL":
                usable_end = max(1.0, min(usable_end, ss - 1))
            if plant["status"] == "LOW":
                usable_end = min(max(usable_end, ss + 1), rop - 1)
        elif key in NEAR_THRESHOLD:
            usable_end = math.ceil(rop * rng.uniform(1.05, 1.12))
        elif key in OVERSTOCK:
            usable_end = math.ceil(mx * rng.uniform(1.12, 1.3))
        else:
            usable_end = math.ceil(rop + (mx - rop) * rng.uniform(0.25, 0.9))
        allocated = float(math.floor(usable_end * alloc_frac))
        on_hand_end = float(usable_end + allocated)

        # 2. walk back: daily issues, receipts where the level would exceed the max, occasional cycle counts
        days = [today - dt.timedelta(days=d) for d in range(1, HISTORY_DAYS + 1)]   # yesterday … 60 days ago
        level = on_hand_end
        ledger: list[tuple[dt.date, str, float]] = []   # (day, type, signed qty) newest first
        cap = mx * rng.uniform(1.0, 1.06) + allocated
        for i, day in enumerate(days):
            issue = _daily_issue(rng, adu, day, weekend[site_id], multiple[material_id])
            if issue > 0:
                ledger.append((day, "GOODS_ISSUE", -issue))
                level += issue
            if level > cap and i < HISTORY_DAYS - 1:
                late = rng.random() < 0.12
                lo = ss * 0.55 if late else ss + 0.1 * (rop - ss)
                hi = ss * 0.95 if late else ss + 0.5 * (rop - ss)
                target_pre = rng.uniform(lo, max(lo, hi)) + allocated
                q = rules.round_up(level - target_pre, multiple[material_id])
                if q > 0 and level - q >= 0:
                    ledger.append((day, "GOODS_RECEIPT", q))
                    level -= q
                cap = mx * rng.uniform(1.0, 1.06) + allocated
            if m["criticality"] in ("A", "B") and adu >= 1 and i % 21 == 9:
                delta = round(level * rng.uniform(-0.004, 0.003), 0)
                if delta:
                    ledger.append((day, "CYCLE_COUNT", delta))
                    level -= delta

        # 3. forward pass: movements, alerts, requests, seeded emails
        ledger.reverse()
        type_rank = {"CYCLE_COUNT": 0, "GOODS_RECEIPT": 1, "GOODS_ISSUE": 2}
        ledger.sort(key=lambda x: (x[0], type_rank[x[1]]))
        owner = owner_of(site_id, m["category"])
        approver = owner_of(site_id, m["category"], "APPROVER")
        open_alert: dict | None = None
        cur = level
        wo = 0
        last_at = None
        for day, mtype, qty in ledger:
            cur = round(cur + qty, 3)
            if mtype == "GOODS_ISSUE":
                wo += 1
                at = _ts(day, 13 + rng.random() * 6)
                ref, src = f"WO-{site_id[2:]}-{day.strftime('%y%m%d')}-{wo % 7 + 1}", "MES"
            elif mtype == "GOODS_RECEIPT":
                at = _ts(day, 8 + rng.random() * 2)
                ref, src = None, "ERP"
            else:
                at = _ts(day, 6 + rng.random())
                ref, src = f"CC-{site_id[2:]}-{day.strftime('%y%m%d')}", "WMS"
            mv = {"site_id": site_id, "material_id": material_id, "movement_type": mtype, "qty": qty,
                  "on_hand_after": cur, "reference": ref, "source": src,
                  "actor": {"MES": "mes-integration", "ERP": "erp-integration", "WMS": "wms-integration"}[src],
                  "note": None, "created_at": at}
            movements.append(mv)
            last_at = at
            usable = max(0.0, cur - allocated)
            status = rules.classify(usable, ss, rop, mx)
            if status in rules.BREACHES and open_alert is None:
                aid = next_id("alert", "AL-")
                rec = rules.recommended_qty(usable, rop, mx, th["min_order_qty"], th["order_multiple"])
                open_alert = {"alert_id": aid, "site_id": site_id, "material_id": material_id, "severity": status,
                              "status": "OPEN", "opened_at": at, "updated_at": at, "escalated_at": None,
                              "on_hand_at_open": usable, "reorder_point": rop, "safety_stock": ss,
                              "days_of_cover": round(usable / adu, 1) if adu else None,
                              "projected_stockout_date": (day + dt.timedelta(days=int(usable / adu))) if adu else None,
                              "recommended_qty": rec, "request_id": None, "acknowledged_by": None,
                              "acknowledged_at": None, "ack_note": None, "resolved_at": None, "resolution": None}
                alerts.append(open_alert)
                kind = {"LOW": "LOW_STOCK", "CRITICAL": "CRITICAL_STOCK", "STOCKOUT": "STOCKOUT"}[status]
                seed_note(at, kind, owner, site_id, material_id, aid, None,
                          f"[{status}] {m['description']} at {site_name[site_id]} below reorder point")
                event(at, "alert.opened", f"{aid} opened ({status})",
                      f"{m['description']} at {site_name[site_id]}: usable {usable:g} {m['uom']} ≤ reorder point {rop:g}",
                      "danger" if status != "LOW" else "warning", "alert", aid, site_id, material_id)
                # the historical cycle's request: raised at the crossing, received with the next receipt
                rid = next_id("request", "RR-")
                trig = {"AUTO_SUBMIT": "AUTO_THRESHOLD", "SUGGEST": "SUGGESTED", "NOTIFY_ONLY": "MANUAL"}[mode]
                requests.append({"request_id": rid, "site_id": site_id, "material_id": material_id, "qty": rec or th["min_order_qty"],
                                 "recommended_qty": rec, "unit_cost": m["unit_cost"], "supplier_id": m["default_supplier_id"],
                                 "need_by_date": day + dt.timedelta(days=lt), "status": "ORDERED", "trigger": trig,
                                 "alert_id": aid, "requested_by": "tracker (auto)" if trig == "AUTO_THRESHOLD" else owner["email"],
                                 "created_at": at, "submitted_at": at, "decided_by": approver["email"],
                                 "decided_at": at + dt.timedelta(hours=3), "decision_note": None,
                                 "po_number": next_id("po", ""), "ordered_at": at + dt.timedelta(hours=3),
                                 "expected_receipt_date": day + dt.timedelta(days=lt), "received_at": None,
                                 "received_qty": None, "note": None, "version": 3, "updated_at": at})
                open_alert["request_id"] = rid
                seed_note(at + dt.timedelta(minutes=2), "REPLENISHMENT_SUBMITTED", approver, site_id, material_id, aid, rid,
                          f"[Approval] {rid} · {m['description']} for {site_name[site_id]}")
            elif open_alert is not None and status in rules.BREACHES and rules.worse(status, open_alert["severity"]):
                open_alert.update(severity=status, escalated_at=at, updated_at=at)
                event(at, "alert.escalated", f"{open_alert['alert_id']} escalated to {status}",
                      f"{m['description']} at {site_name[site_id]}", "danger", "alert", open_alert["alert_id"],
                      site_id, material_id)
            elif open_alert is not None and status not in rules.BREACHES:
                open_alert.update(status="RESOLVED", resolved_at=at, updated_at=at,
                                  resolution="Recovered above the reorder point (goods receipt)")
                req = next((r for r in requests if r["request_id"] == open_alert["request_id"]), None)
                if req is not None and mtype == "GOODS_RECEIPT":
                    req.update(status="RECEIVED", received_at=at, received_qty=qty, qty=qty, updated_at=at, version=4)
                    mv["reference"] = f"PO {req['po_number']}"
                    event(at, "request.received", f"{req['request_id']} received",
                          f"PO {req['po_number']}: {qty:g} {m['uom']} of {m['description']}", "success", "request",
                          req["request_id"], site_id, material_id, "erp-integration")
                event(at, "alert.resolved", f"{open_alert['alert_id']} resolved", "Recovered above the reorder point",
                      "success", "alert", open_alert["alert_id"], site_id, material_id)
                open_alert = None
            if mtype == "GOODS_RECEIPT" and mv["reference"] is None:
                mv["reference"] = f"PO {next_id('po', '')}"
        # receipts that resolved nothing still reference a PO; a request left ORDERED by the window is closed out
        for r in requests:
            if r["site_id"] == site_id and r["material_id"] == material_id and r["status"] == "ORDERED" \
                    and (open_alert is None or r["alert_id"] != open_alert["alert_id"]):
                r.update(status="RECEIVED", received_at=r["ordered_at"] + dt.timedelta(days=lt), received_qty=r["qty"])

        # 4. the planted / current breach state at the anchor
        end_usable = max(0.0, cur - allocated)
        end_status = rules.classify(end_usable, ss, rop, mx)
        if end_status in rules.BREACHES and open_alert is None:   # defensive: the ledger must leave an open alert
            raise AssertionError(f"{key} ends breached without an open alert")
        if open_alert is not None:
            req = next((r for r in requests if r["request_id"] == open_alert["request_id"]), None)
            want = (plant or {}).get("request", "ORDERED")
            open_alert["status"] = (plant or {}).get("alert", "OPEN")
            if open_alert["status"] == "ACKNOWLEDGED":
                open_alert.update(acknowledged_by=owner["email"], acknowledged_at=open_alert["opened_at"] + dt.timedelta(hours=1),
                                  ack_note="PO placed, expediting with the supplier")
            if req is not None:
                if want is None:
                    requests.remove(req)
                    open_alert["request_id"] = None
                    notifications[:] = [n for n in notifications if n["request_id"] != req["request_id"]]
                elif want == "ORDERED":
                    eta = (plant or {}).get("eta", max(1, lt // 3))
                    req.update(status="ORDERED", expected_receipt_date=today + dt.timedelta(days=eta),
                               received_at=None, received_qty=None)
                elif want == "SUBMITTED":
                    req.update(status="SUBMITTED", decided_by=None, decided_at=None, po_number=None, ordered_at=None,
                               expected_receipt_date=None, version=2,
                               trigger="AUTO_THRESHOLD", requested_by="tracker (auto)")
                elif want == "DRAFT":
                    # the tracker's draft follows the stock (service.assess_position re-sizes it), so seed it at the
                    # end-state recommendation — otherwise the first sweep after a seed re-sizes it at once
                    rec_now = rules.recommended_qty(end_usable, rop, mx, th["min_order_qty"], th["order_multiple"])
                    req.update(status="DRAFT", submitted_at=None, decided_by=None, decided_at=None, po_number=None,
                               ordered_at=None, expected_receipt_date=None, version=1, trigger="SUGGESTED",
                               requested_by="tracker (auto)", qty=rec_now or req["qty"],
                               recommended_qty=rec_now or req["recommended_qty"])
                    notifications[:] = [n for n in notifications if n["request_id"] != req["request_id"]]
        positions.append({"site_id": site_id, "material_id": material_id, "storage_location": loc, "on_hand": cur,
                          "allocated": allocated, "quarantine": QUARANTINE.get(key, 0.0), "last_movement_at": last_at,
                          "updated_at": now})
        thresholds.append({"site_id": site_id, "material_id": material_id, **th, "lead_time_days": lt,
                           "replenishment_mode": mode, "version": 1, "updated_by": "seed", "updated_at": now})

    for i, mv in enumerate(movements, start=1):
        mv["movement_id"] = i
    for i, ev in enumerate(sorted(activity, key=lambda e: e["occurred_at"]), start=1):
        ev["event_id"] = i
    activity.sort(key=lambda e: e["event_id"])
    settings = [{"key": "seeded", "value": {"at": now.isoformat(), "generator_seed": SEED, "history_days": HISTORY_DAYS},
                 "updated_by": "seed", "updated_at": now}]
    return {
        "site": sites, "supplier": suppliers, "material": materials, "contact": contacts,
        "site_responsibility": responsibilities, "inventory_position": positions, "inventory_threshold": thresholds,
        "inventory_movement": movements, "inventory_alert": alerts, "replenishment_request": requests,
        "notification": notifications, "activity_event": activity, "audit_event": [], "app_setting": settings,
        "app_admin": [], "_sequences": dict(seq), "_anchor": now,
    }


def scenario_lines(scenario: dict, positions: dict[tuple[str, str], dict]) -> list[dict]:
    """Quantities each scenario line consumes *now*: enough to cross the reorder point (LOW scenarios) or the
    safety stock (CRITICAL scenarios) from the current usable stock, never more than is on hand.
    ``positions`` maps (site, material) → a Position view row (usable, reorder_point, safety_stock, uom…)."""
    out = []
    for material_id in scenario["lines"]:
        p = positions.get((scenario["site_id"], material_id))
        if p is None:
            continue
        usable = float(p["usable"])
        if scenario["severity"] == "CRITICAL":
            target = math.floor(float(p["safety_stock"]) * 0.6)
        else:
            target = math.floor(float(p["reorder_point"]) * 0.9)
        target = max(0.0, min(target, float(p["reorder_point"]) - 1))
        qty = usable - target
        floor_qty = max(1.0, round(float(p["adu"]) * 1.5)) if p.get("adu") else 1.0
        qty = max(qty, floor_qty)
        qty = min(qty, usable)
        step = 1.0 if p["uom"] in ("kg", "L", "roll", "box", "pack") or usable < 1000 else 100.0
        qty = math.ceil(qty / step) * step
        qty = min(qty, usable)
        if qty > 0:
            out.append({"material_id": material_id, "sku": p["sku"], "description": p["description"], "qty": qty,
                        "uom": p["uom"]})
    return out
