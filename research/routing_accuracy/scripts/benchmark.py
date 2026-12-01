#!/usr/bin/env python3
"""Benchmark public 11Ship API, optional Valhalla endpoints, and opt-in Google Routes."""
from __future__ import annotations

import argparse, csv, json, math, os, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from geographiclib.geodesic import Geodesic

HERE = Path(__file__).resolve().parents[1]
EARTH_RADIUS_M = 6371008.8

def haversine(a_lat, a_lng, b_lat, b_lng):
    r=math.pi/180; dlat=(b_lat-a_lat)*r; dlng=(b_lng-a_lng)*r
    h=math.sin(dlat/2)**2+math.cos(a_lat*r)*math.cos(b_lat*r)*math.sin(dlng/2)**2
    return 2*EARTH_RADIUS_M*math.asin(min(1,math.sqrt(h)))

def post(url, body, headers=None, timeout=12):
    payload=json.dumps(body).encode(); req=urllib.request.Request(url,payload,{"content-type":"application/json",**(headers or {})})
    started=time.perf_counter()
    try:
        with urllib.request.urlopen(req,timeout=timeout) as res: return res.status,json.load(res),round((time.perf_counter()-started)*1000,3)
    except urllib.error.HTTPError as e:
        return e.code,{"error":e.read(512).decode("utf-8","replace")},round((time.perf_counter()-started)*1000,3)
    except Exception as e:
        return 0,{"error":type(e).__name__},round((time.perf_counter()-started)*1000,3)

def valhalla(origin,a,b):
    code,data,latency=post(origin.rstrip("/")+"/route",{"locations":[{"lat":a[0],"lon":a[1]},{"lat":b[0],"lon":b[1]}]})
    try: leg=data["trip"]["legs"][0]; return code,round(float(leg["summary"]["length"])*1000),round(float(leg["summary"]["time"])),data.get("route_version"),latency
    except Exception: return code,None,None,None,latency

def backend(origin,shop_id,destination):
    code,data,latency=post(origin.rstrip("/")+"/discovery/route-distances",{"origin":{"lat":destination[0],"lng":destination[1]},"shop_ids":[shop_id]})
    try: entry=data["data"]["distances"][0]; return code,entry["distance_m"],entry["status"],latency
    except Exception: return code,None,"ERROR",latency

def google(a,b):
    key=os.environ.get("GOOGLE_MAPS_API_KEY")
    if not key or os.environ.get("GOOGLE_ROUTES_AUDIT_APPROVED") != "YES": return None,None,None,"BLOCKED_NOT_AUTHORIZED",None
    body={"origin":{"location":{"latLng":{"latitude":a[0],"longitude":a[1]}}},"destination":{"location":{"latLng":{"latitude":b[0],"longitude":b[1]}}},"travelMode":"TWO_WHEELER"}
    headers={"X-Goog-Api-Key":key,"X-Goog-FieldMask":"routes.distanceMeters,routes.duration"}
    code,data,latency=post("https://routes.googleapis.com/directions/v2:computeRoutes",body,headers)
    try: route=data["routes"][0]; return code,route["distanceMeters"],route.get("duration"),"ROUTE",latency
    except Exception: return code,None,None,"ERROR",latency

def main():
    p=argparse.ArgumentParser(); p.add_argument("--routes",type=Path,default=HERE/"datasets/test_routes.csv"); p.add_argument("--out",type=Path,default=HERE/"results/benchmark_results.csv"); p.add_argument("--backend",default="https://103.9.78.67.sslip.io/v1"); p.add_argument("--local-valhalla"); p.add_argument("--production-valhalla"); p.add_argument("--google",action="store_true"); p.add_argument("--limit",type=int); args=p.parse_args()
    source=list(csv.DictReader(args.routes.open(encoding="utf-8-sig"))); source=source[:args.limit] if args.limit else source
    def measure(item):
        measured=[]
        points={"AB":((float(item["a_lat"]),float(item["a_lng"])),(float(item["b_lat"]),float(item["b_lng"]))),"BA":((float(item["b_lat"]),float(item["b_lng"])),(float(item["a_lat"]),float(item["a_lng"])))}
        for direction,(a,b) in points.items():
            row={"route_id":item["route_id"],"direction":direction,"test_group":item["test_group"],"recorded_at":datetime.now(timezone.utc).isoformat(),"backend_release_sha":"69d85adec660938cf9c605c7bfdebb163eee9672","production_route_version":"valhalla-3.9.1/motorcycle-shortest-6bc733fe/1a8a97245a2a","a_lat":a[0],"a_lng":a[1],"b_lat":b[0],"b_lng":b[1],"haversine_m":round(haversine(*a,*b),3),"wgs84_m":round(Geodesic.WGS84.Inverse(*a,*b)["s12"],3)}
            if direction=="AB":
                code,dist,status,lat=backend(args.backend,item["production_shop_id"],b); row.update(backend_http=code,backend_distance_m=dist,backend_status=status,backend_latency_ms=lat)
            else: row.update(backend_http="",backend_distance_m="",backend_status="NOT_QUERYABLE_PUBLIC_API",backend_latency_ms="")
            for label,origin in (("local",args.local_valhalla),("production",args.production_valhalla)):
                if origin: code,dist,dur,ver,lat=valhalla(origin,a,b); row.update({f"{label}_http":code,f"{label}_distance_m":dist,f"{label}_duration_s":dur,f"{label}_route_version":ver,f"{label}_latency_ms":lat})
                else: row.update({f"{label}_http":"",f"{label}_distance_m":"",f"{label}_duration_s":"",f"{label}_route_version":"NOT_CONFIGURED",f"{label}_latency_ms":""})
            if args.google: code,dist,dur,status,lat=google(a,b); row.update(google_http=code or "",google_distance_m=dist or "",google_duration=dur or "",google_status=status,google_latency_ms=lat or "")
            else: row.update(google_http="",google_distance_m="",google_duration="",google_status="NOT_REQUESTED",google_latency_ms="")
            measured.append(row)
        return measured
    rows=[]
    # Matches the backend/Valhalla production concurrency ceiling; never fan out
    # enough calls to bypass the public rate limiter.
    with ThreadPoolExecutor(max_workers=4) as pool:
        for measured in pool.map(measure, source): rows.extend(measured)
    args.out.parent.mkdir(parents=True,exist_ok=True)
    with args.out.open("w",encoding="utf-8",newline="") as f: w=csv.DictWriter(f,fieldnames=rows[0],lineterminator="\n"); w.writeheader(); w.writerows(rows)
    print(json.dumps({"logical_routes":len(source),"directed_results":len(rows),"output":str(args.out)}))
if __name__=="__main__": main()
