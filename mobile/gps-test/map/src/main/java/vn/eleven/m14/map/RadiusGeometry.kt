package vn.eleven.m14.map

import kotlin.math.PI
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

object RadiusGeometry {
    const val EARTH_RADIUS_M = 6_371_008.8

    const val RING_STEPS = 360

    fun haversineMeters(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
        val rad = PI / 180.0
        val dLat = (lat2 - lat1) * rad
        val dLon = (lon2 - lon1) * rad
        val h = sin(dLat / 2).let { it * it } + cos(lat1 * rad) * cos(lat2 * rad) * sin(dLon / 2).let { it * it }
        return 2 * EARTH_RADIUS_M * asin(min(1.0, sqrt(h)))
    }

    fun isInside(centerLat: Double, centerLon: Double, lat: Double, lon: Double, radiusM: Double): Boolean =
        haversineMeters(centerLat, centerLon, lat, lon) <= radiusM

    fun destination(lat: Double, lon: Double, distanceM: Double, bearingRad: Double): DoubleArray {
        val angular = distanceM / EARTH_RADIUS_M
        val lat1 = Math.toRadians(lat)
        val lon1 = Math.toRadians(lon)
        val lat2 = asin(sin(lat1) * cos(angular) + cos(lat1) * sin(angular) * cos(bearingRad))
        val lon2 = lon1 + atan2(sin(bearingRad) * sin(angular) * cos(lat1), cos(angular) - sin(lat1) * sin(lat2))
        return doubleArrayOf(Math.toDegrees(lat2), Math.toDegrees(lon2))
    }

    fun ring(lat: Double, lon: Double, radiusM: Double, steps: Int = RING_STEPS): List<DoubleArray> =
        (0..steps).map { destination(lat, lon, radiusM, 2.0 * PI * (it % steps) / steps) }

    val worldRing: List<DoubleArray> = listOf(
        doubleArrayOf(-85.0, -180.0), doubleArrayOf(85.0, -180.0), doubleArrayOf(85.0, 180.0), doubleArrayOf(-85.0, 180.0), doubleArrayOf(-85.0, -180.0),
    )

    fun bounds(lat: Double, lon: Double, radiusM: Double): DoubleArray {
        val angular = radiusM / EARTH_RADIUS_M
        val latDelta = Math.toDegrees(angular)
        val c = cos(Math.toRadians(lat)).coerceAtLeast(1e-6)
        val lonDelta = Math.toDegrees(asin(min(1.0, sin(angular) / c)))
        return doubleArrayOf(lat - latDelta, lon - lonDelta, lat + latDelta, lon + lonDelta)
    }

    fun isUsableCentre(lat: Double?, lon: Double?): Boolean =
        lat != null && lon != null && lat.isFinite() && lon.isFinite() && lat in -90.0..90.0 && lon in -180.0..180.0 && !(lat == 0.0 && lon == 0.0)
}
