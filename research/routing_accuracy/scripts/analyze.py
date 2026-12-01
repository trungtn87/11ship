#!/usr/bin/env python3
"""Create reproducible non-Google metrics and charts; never treats straight-line distance as routing truth."""
from pathlib import Path
import hashlib
import json
import numpy as np
import pandas as pd
import matplotlib.pyplot as plt

HERE=Path(__file__).resolve().parents[1]
data=pd.read_csv(HERE/'results/benchmark_results.csv')
ab=data[data.direction=='AB'].copy()
ab['backend_distance_m']=pd.to_numeric(ab.backend_distance_m)
ab['sphere_wgs84_delta_m']=ab.haversine_m-ab.wgs84_m
ab['route_minus_wgs84_m']=ab.backend_distance_m-ab.wgs84_m
ab['route_to_wgs84_ratio']=ab.backend_distance_m/ab.wgs84_m
linear=ab[['route_id','test_group','a_lat','a_lng','b_lat','b_lng','haversine_m','wgs84_m','sphere_wgs84_delta_m']]
linear.to_csv(HERE/'results/linear_distance_results.csv',index=False,lineterminator='\n')
pricing=ab[['route_id','test_group','haversine_m','wgs84_m','backend_distance_m']].copy()
pricing['haversine_fee_vnd']=''; pricing['wgs84_fee_vnd']=''; pricing['backend_fee_vnd']=''; pricing['google_distance_m']=''; pricing['google_fee_vnd']=''; pricing['status']='BLOCKED_ACTIVE_POLICY_AND_GOOGLE'
pricing.to_csv(HERE/'results/pricing_comparison.csv',index=False,lineterminator='\n')
summary={
 'sample':{'logical_routes':len(ab),'directed_routes':len(data)},
 'linear_model':{'mean_abs_sphere_vs_wgs84_m':float(ab.sphere_wgs84_delta_m.abs().mean()),'p95_abs_m':float(ab.sphere_wgs84_delta_m.abs().quantile(.95)),'max_abs_m':float(ab.sphere_wgs84_delta_m.abs().max()),'max_relative_pct':float((ab.sphere_wgs84_delta_m.abs()/ab.wgs84_m*100).max())},
 'production_backend':{'success_pct':float((ab.backend_status=='ROUTE').mean()*100),'latency_p50_ms':float(ab.backend_latency_ms.quantile(.5)),'latency_p95_ms':float(ab.backend_latency_ms.quantile(.95)),'latency_p99_ms':float(ab.backend_latency_ms.quantile(.99)),'route_to_wgs84_median':float(ab.route_to_wgs84_ratio.median()),'route_longer_than_wgs84_pct':float((ab.route_minus_wgs84_m>0).mean()*100),'max_route_minus_wgs84_m':float(ab.route_minus_wgs84_m.max())},
 'google':{'status':'BLOCKED_GOOGLE_MAPS_API','reason':'No authorized key/billing/storage approval in audit environment'}
}
with (HERE/'results/summary.json').open('w',encoding='utf-8',newline='\n') as stream: stream.write(json.dumps(summary,ensure_ascii=False,indent=2)+'\n')
(HERE/'charts').mkdir(exist_ok=True)
plt.figure(figsize=(7,5)); plt.scatter(ab.wgs84_m,ab.backend_distance_m,s=18,alpha=.65); limit=max(ab.wgs84_m.max(),ab.backend_distance_m.max()); plt.plot([0,limit],[0,limit],'--',color='gray'); plt.xlabel('WGS84 geodesic (m)'); plt.ylabel('11Ship production road route (m)'); plt.title('Road route versus straight-line geodesic (not an accuracy score)'); plt.tight_layout(); plt.savefig(HERE/'charts/route_vs_geodesic.png',dpi=160); plt.close()
plt.figure(figsize=(7,5)); ab.groupby('test_group').route_to_wgs84_ratio.median().sort_values().plot.barh(); plt.xlabel('Median road / WGS84 ratio'); plt.title('Route elongation by sampling group'); plt.tight_layout(); plt.savefig(HERE/'charts/route_ratio_by_group.png',dpi=160); plt.close()
checksums={}
for relative in ('datasets/test_routes.csv','results/benchmark_results.csv','results/linear_distance_results.csv','results/pricing_comparison.csv'):
    checksums[relative]=hashlib.sha256((HERE/relative).read_bytes()).hexdigest()
with (HERE/'results/checksums.json').open('w',encoding='utf-8',newline='\n') as stream: stream.write(json.dumps(checksums,indent=2)+'\n')
print(json.dumps(summary,ensure_ascii=False))
