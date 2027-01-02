import importlib.util, json, subprocess, unittest
from pathlib import Path
path=Path(__file__).with_name("collect-google-trends.py")
spec=importlib.util.spec_from_file_location("collector",path)
mod=importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
T="2027-01-02T13:00:00Z"
def feed(items):
    return ('<rss xmlns:ht="https://trends.google.com/trending/rss"><channel>'+items+'</channel></rss>').encode()
class CollectorTest(unittest.TestCase):
    def test_bounds_and_no_external_content(self):
        result=mod.parse_feed(feed('<item><title>الرياضة</title><ht:approx_traffic>1,000+</ht:approx_traffic><description>external</description><link>https://example.com</link></item>'),'EG',T)
        self.assertEqual(result[0]['score'],1000)
        self.assertNotIn("description",result[0])
        self.assertNotIn("link",result[0])
    def test_rejects_entities_and_invalid_payload(self):
        for raw in [b'', b'<!DOCTYPE rss><rss><channel/></rss>',b'<html/>',b'x'*(mod.MAX_BYTES+1)]:
            with self.assertRaises((ValueError, mod.ET.ParseError)):
                mod.parse_feed(raw,'EG',T)
    def test_stale_retains_last_success(self):
        previous={"countries":[{"country":"eg","status":"ok","observedAt":T,"snapshot":{"terms":[{"term":"الرياضة"}]},"digest":"old"}]}
        new={"countries":[{"country":"eg","status":"unavailable"},{"country":"qa","status":"unavailable"}]}
        result=mod.retain_last_good(new,previous)
        self.assertEqual(result["countries"][0]["status"],"stale")
        self.assertEqual(result["countries"][0]["observedAt"],T)
        self.assertEqual(result["countries"][0]["digest"],"old")
        self.assertEqual(result["countries"][1]["status"],"unavailable")
    def test_existing_gate_and_duplicates(self):
        rows=mod.parse_feed(feed('<item><title>الرياضة</title><ht:approx_traffic>100+</ht:approx_traffic></item><item><title>الرياضة</title><ht:approx_traffic>200+</ht:approx_traffic></item><item><title>OnlyFans</title></item>'),'EG',T)
        batch={"version":1,"observations":[{"country":"eg","observedAt":T,"status":"ok","rows":rows},{"country":"qa","status":"unavailable"}]}
        r=subprocess.run(["node","--experimental-strip-types",str(path.with_name("build-google-trends-shadow.mts"))],input=json.dumps(batch),text=True,capture_output=True,check=True)
        data=json.loads(r.stdout)
        self.assertEqual(len(data["countries"][0]["snapshot"]["terms"]),1)
        self.assertEqual(data["countries"][0]["snapshot"]["terms"][0]["score"],200)
        self.assertEqual(data["countries"][1]["status"],"unavailable")
        self.assertNotIn("OnlyFans",r.stdout)
if __name__=="__main__":
    unittest.main()
