import math
import unittest
from geographiclib.geodesic import Geodesic

R = 6371008.8
def haversine(a,b):
    rad=math.pi/180; dlat=(b[0]-a[0])*rad; dlng=(b[1]-a[1])*rad
    h=math.sin(dlat/2)**2+math.cos(a[0]*rad)*math.cos(b[0]*rad)*math.sin(dlng/2)**2
    return 2*R*math.asin(min(1,math.sqrt(h)))

class DistanceTest(unittest.TestCase):
    def test_same_point(self): self.assertEqual(haversine((22.66,106.25),(22.66,106.25)),0)
    def test_symmetry(self):
        a,b=(22.6657,106.257),(22.653075,106.270727)
        self.assertAlmostEqual(haversine(a,b),haversine(b,a),places=9)
    def test_sphere_vs_wgs84_is_model_error_not_implementation_error(self):
        a,b=(22.6657,106.257),(22.75,106.35)
        sphere=haversine(a,b); ellipsoid=Geodesic.WGS84.Inverse(*a,*b)["s12"]
        self.assertLess(abs(sphere-ellipsoid)/ellipsoid,0.005)
    def test_short_distance(self):
        self.assertTrue(90 < haversine((22.66,106.25),(22.6609,106.25)) < 110)

if __name__ == "__main__": unittest.main()
