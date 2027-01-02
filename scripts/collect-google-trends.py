#!/usr/bin/env python3
"""Bounded shadow collector. No WordPress or hosting requests; raw RSS stays in memory."""
import argparse, datetime as dt, json, re, subprocess, sys, time
import urllib.request, urllib.error, xml.etree.ElementTree as ET
from pathlib import Path

COUNTRIES = frozenset("SA AE EG KW QA BH OM JO LB IQ SY SD PS YE LY TN DZ MA MR SO DJ KM".split())
DEFAULT = ("SA", "EG", "MA", "QA", "TN", "AE")
MAX_BYTES = 512_000
MAX_ITEMS = 50
BASE = "https://trends.google.com/trending/rss?geo="
ROOT = Path(__file__).resolve().parent.parent

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

def get_feed(country):
    # One request per selected geography; no retries, no image/news crawls.
    if country not in COUNTRIES:
        raise ValueError("invalid_country")
    request = urllib.request.Request(BASE + country, headers={"User-Agent": "ArabTrend-RSS/1.0", "Accept": "application/rss+xml, application/xml, text/xml"})
    with urllib.request.build_opener(NoRedirect()).open(request, timeout=12) as response:
        if response.status != 200:
            raise ValueError("non_200")
        content = response.read(MAX_BYTES + 1)
    return content

def parse_feed(content, country, observed_at):
    if not content or len(content) > MAX_BYTES or re.search(br"<!DOCTYPE|<!ENTITY", content, re.I):
        raise ValueError("invalid_xml")
    root = ET.fromstring(content)
    if root.tag != "rss" or root.find("channel") is None:
        raise ValueError("not_rss")
    rows = []
    for item in root.findall("./channel/item")[:MAX_ITEMS]:
        title = (item.findtext("title") or "").strip()
        if not title or len(title) > 240:
            continue
        traffic = next((c.text or "" for c in item if c.tag.rsplit("}",1)[-1] == "approx_traffic"), "")
        score = re.fullmatch(r"([\d,]+)\+?", traffic.strip())
        row = {"country": country.lower(), "term": title, "source": "google", "observedAt": observed_at,
               "sourceUrl": "https://trends.google.com/trending?geo=" + country}
        if score:
            row["score"] = int(score.group(1).replace(",", ""))
        # No news URLs, article snippets, publisher logos, photos, or underlying page fetches.
        rows.append(row)
    return rows

def collect(countries):
    observations = []
    for i, country in enumerate(countries):
        if i:
            time.sleep(1.5)
        try:
            feed = get_feed(country)
            observed = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00","Z")
            rows = parse_feed(feed, country, observed)
            observations.append({"country":country.lower(),"observedAt":observed,"rows":rows, "status":"ok" if rows else "empty"})
        except urllib.error.HTTPError as e:
            observations.append({"country":country.lower(),"status":"unavailable","error":f"HTTP_{e.code}"})
            if e.code == 429:
                # Honor the provider's rate limit, no retry or further requests in this run.
                observations.extend({"country":remaining.lower(),"status":"unavailable","error":"rate_limit_stop"} for remaining in countries[i+1:])
                break
        except Exception as e:
            # Never log raw feed, terms, credentials or remote content.
            observations.append({"country":country.lower(),"status":"unavailable","error":type(e).__name__})
    return {"version":1,"source":"Google Trends Trending now RSS","observations":observations}

def retain_last_good(doc, previous):
    """Preserve only previous screened snapshots and label data explicitly stale."""
    prior = {c.get("country"): c for c in previous.get("countries", [])
             if c.get("status") in ("ok", "stale") and isinstance(c.get("snapshot"), dict)}
    for c in doc["countries"]:
        if c["status"] == "ok":
            continue
        old = prior.get(c["country"])
        if old:
            c.update({"status":"stale","observedAt":old["observedAt"],
                      "snapshot":old["snapshot"],"digest":old["digest"]})
    return doc

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--countries",nargs="+",default=list(DEFAULT))
    parser.add_argument("--output",required=True)
    args=parser.parse_args()
    countries=tuple(dict.fromkeys(c.upper() for c in args.countries))
    if not countries or len(countries)>len(COUNTRIES) or any(c not in COUNTRIES for c in countries):
        parser.error("invalid countries")
    raw=collect(countries)
    # No raw batch is written even temporarily: the existing repository gate processes stdin.
    filtered=subprocess.run(["node","--experimental-strip-types",str(ROOT/"scripts/build-google-trends-shadow.mts")],
        input=json.dumps(raw,ensure_ascii=False),text=True,capture_output=True,timeout=30,check=True)
    doc=json.loads(filtered.stdout)
    out=Path(args.output)
    if out.exists():
        # Refuse excessive/corrupt previous snapshots; do not replace them blindly.
        if out.stat().st_size > MAX_BYTES:
            raise ValueError("previous_snapshot_too_large")
        previous=json.loads(out.read_text(encoding="utf-8"))
        if previous.get("mode")!="shadow-only" or previous.get("version")!=1:
            raise ValueError("incompatible_previous_snapshot")
        doc=retain_last_good(doc,previous)
    out.parent.mkdir(parents=True,exist_ok=True)
    temp=out.with_suffix(out.suffix+".tmp")
    temp.write_text(json.dumps(doc,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    temp.replace(out)
    print(json.dumps({"countries":[{"country":c["country"],"status":c["status"],"accepted":len(c.get("snapshot",{}).get("terms",[]))} for c in doc["countries"]],"bytes":out.stat().st_size},ensure_ascii=False))
    if not any(c["status"]=="ok" for c in doc["countries"]):
        sys.exit(1)

if __name__=="__main__":
    main()
