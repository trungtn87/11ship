import csv
import unittest
from collections import Counter
from pathlib import Path

DATA=Path(__file__).resolve().parents[1]/'datasets/test_routes.csv'

class DatasetTest(unittest.TestCase):
    def test_structure_distribution_and_privacy(self):
        with DATA.open(encoding='utf-8') as stream:
            rows=list(csv.DictReader(stream))
        self.assertEqual(len(rows),100)
        self.assertEqual(len({r['route_id'] for r in rows}),100)
        self.assertEqual(Counter(r['test_group'] for r in rows),Counter({
          'noi_thanh_duong_chinh':20,'ngo_nho_duong_dan_sinh':20,'qua_cau_ven_song':10,
          'duong_mot_chieu':10,'ngoai_thanh_doi_doc':10,'sat_moc_phi_nghien_cuu':20,
          'thay_the_don_hang_bang_osm_cong_khai':10}))
        for r in rows:
            for key in ('a_lat','b_lat'): self.assertTrue(22.43 <= float(r[key]) <= 22.91)
            for key in ('a_lng','b_lng'): self.assertTrue(106.0 <= float(r[key]) <= 106.52)
            self.assertNotIn('customer',r['source'].lower())

if __name__=='__main__': unittest.main()
