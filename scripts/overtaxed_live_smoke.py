#!/usr/bin/env python3
"""OverTaxed production route + copy smoke.

Usage:
  python scripts/overtaxed_live_smoke.py https://www.overtaxed-il.com

Route status failures are hard failures. Copy checks hard-fail only on positive
marketing claims or stale live-count phrasing; negative disclaimers such as
"we do not guarantee a reduction" are explicitly allowed.
"""
from __future__ import annotations

import re
import sys
import urllib.error
import urllib.request
from html import unescape

BASE = sys.argv[1].rstrip("/") if len(sys.argv) > 1 else "https://www.overtaxed-il.com"
ROUTES = ["/", "/hoa", "/pricing", "/deadlines", "/faq", "/appeal-packet", "/appeal-contingency", "/terms", "/contact"]
UA = "RexOverTaxedLiveSmoke/1.1"

NEGATIVE_GUARANTEE_DISCLAIMER = re.compile(
    r"\b(?:do(?:es)?\s+not|no|not)\s+guarantee(?:d)?\b|\bno\s+reduction\s+is\s+guaranteed\b",
    re.I,
)

HARD_COPY_PATTERNS = {
    "alexy_full_name": re.compile(r"Alexy\s+Kaplun", re.I),
    "updated_weekly": re.compile(r"Updated\s+Weekly", re.I),
    "money_back_guarantee": re.compile(
        r"money[- ]back\s+guarantee|procedural\s+money[- ]back\s+guarantee",
        re.I,
    ),
    "guaranteed_savings": re.compile(r"guaranteed\s+(?:savings|reduction|result|outcome)", re.I),
    "satisfaction_guarantee": re.compile(r"100%\s+satisfaction\s+guarantee", re.I),
    "risk_free": re.compile(r"risk[- ]free", re.I),
    "stale_township_count_marketing": re.compile(
        r"all\s+38\s+townships|see\s+all\s+38\s+townships|\b38\s+townships\b",
        re.I,
    ),
    "fake_live_ticker": re.compile(r"township\s+ticker|live\s+township", re.I),
}


from html.parser import HTMLParser
from urllib.parse import urlsplit

APPROVED_BOARD_DEADLINES_URL = "https://www.cookcountyboardofreview.com/dates-and-deadlines"
APPROVED_ASSESSOR_CALENDAR_URL = "https://www.cookcountyassessoril.gov/assessment-calendar-and-deadlines"
OLD_BOARD_HREF_MARKER = "cookcountyboardofreview.com/appeal-calendar"
OFFICIAL_SOURCE_TIMEOUT_SECONDS = 20


class _DeadlineSourceLinkParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.source_hrefs: list[str] = []
        self.all_hrefs: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag != "a":
            return
        attr_map = {k: (v or "") for k, v in attrs}
        href = attr_map.get("href", "").strip()
        if href:
            self.all_hrefs.append(href)
        if "ot-deadline-source-link" in attr_map.get("class", "").split():
            self.source_hrefs.append(href)


def _same_official_target(expected: str, final: str) -> bool:
    exp, got = urlsplit(expected), urlsplit(final)
    return (
        got.scheme == "https"
        and got.netloc.lower() == exp.netloc.lower()
        and (got.path.rstrip("/") or "/") == (exp.path.rstrip("/") or "/")
    )


def _check_official_source_url(url: str) -> bool:
    # Only ever called with the fixed approved constants, never with hrefs parsed from page HTML.
    req = urllib.request.Request(url, headers={"User-Agent": UA}, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=OFFICIAL_SOURCE_TIMEOUT_SECONDS) as r:
            code = r.getcode()
            final = r.geturl()
    except urllib.error.HTTPError as e:
        print(f"OFFICIAL_SOURCE {url} HTTP {e.code} FAIL")
        return False
    except Exception as e:  # noqa: BLE001 - diagnostic script
        print(f"OFFICIAL_SOURCE {url} FETCH_ERROR {e!r} FAIL")
        return False
    ok = code == 200 and _same_official_target(url, final)
    print(f"OFFICIAL_SOURCE {url} HTTP {code} final={final} {'PASS' if ok else 'FAIL'}")
    return ok


def check_deadline_source_links(body: str) -> bool:
    parser = _DeadlineSourceLinkParser()
    try:
        parser.feed(body)
        parser.close()
    except Exception as e:  # noqa: BLE001 - diagnostic script
        print(f"DEADLINE_SOURCE_PARSE_ERROR {e!r} FAIL")
        return False

    ok = True
    for url in (APPROVED_BOARD_DEADLINES_URL, APPROVED_ASSESSOR_CALENDAR_URL):
        count = parser.source_hrefs.count(url)
        link_ok = count == 1
        print(f"DEADLINE_SOURCE_LINK {url} count={count} {'PASS' if link_ok else 'FAIL'}")
        ok = ok and link_ok

    old_hits = [h for h in parser.all_hrefs if OLD_BOARD_HREF_MARKER in h]
    old_ok = not old_hits and OLD_BOARD_HREF_MARKER not in body
    print(f"DEADLINE_OLD_BOARD_HREF absent={old_ok} hits={old_hits!r} {'PASS' if old_ok else 'FAIL'}")
    ok = ok and old_ok

    for url in (APPROVED_BOARD_DEADLINES_URL, APPROVED_ASSESSOR_CALENDAR_URL):
        fetched_ok = _check_official_source_url(url)
        ok = fetched_ok and ok

    print(f"DEADLINE_SOURCES {'PASS' if ok else 'FAIL'}")
    return ok


def html_to_text(body: str) -> str:
    return re.sub(r"\s+", " ", unescape(re.sub(r"<[^>]+>", " ", body))).strip()


def fetch(path: str) -> tuple[int | None, str]:
    req = urllib.request.Request(BASE + path, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return r.getcode(), r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")
    except Exception as e:  # noqa: BLE001 - diagnostic script
        return None, f"FETCH_ERROR: {e!r}"


def snippets(text: str, pattern: re.Pattern[str], limit: int = 5) -> list[str]:
    out: list[str] = []
    for match in pattern.finditer(text):
        start = max(0, match.start() - 90)
        end = min(len(text), match.end() + 90)
        out.append(text[start:end].strip())
        if len(out) >= limit:
            break
    return out


def strip_allowed_negative_guarantee_disclaimers(text: str) -> str:
    return NEGATIVE_GUARANTEE_DISCLAIMER.sub("", text)


def main() -> int:
    hard_fail = False
    texts: dict[str, str] = {}

    print(f"BASE {BASE}")
    for path in ROUTES:
        code, body = fetch(path)
        print(f"ROUTE {path} HTTP {code} bytes={len(body)}")
        if code != 200:
            hard_fail = True
        if path == "/deadlines" and code == 200:
            if not check_deadline_source_links(body):
                hard_fail = True
        texts[path] = html_to_text(body)

    combined = "\n".join(texts.values())
    for required in ["support@overtaxed-il.com", "(847) 461-3189"]:
        ok = required in combined
        print(f"REQUIRED {required}: {'PASS' if ok else 'FAIL'}")
        hard_fail = hard_fail or not ok

    for path, text in texts.items():
        claim_text = strip_allowed_negative_guarantee_disclaimers(text)
        for label, pat in HARD_COPY_PATTERNS.items():
            hits = snippets(claim_text, pat)
            if hits:
                hard_fail = True
                print(f"HARD_COPY {path} {label}")
                for hit in hits:
                    print(f"  {hit}")

    if hard_fail:
        print("SMOKE_FAIL")
        return 2
    print("SMOKE_PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
