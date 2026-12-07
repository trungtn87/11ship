package vn.eleven.n11

import java.security.MessageDigest

object N11PeerPolicy {
    const val FOOD_PACKAGE = "vn.eleven.food"
    const val SHIP_PACKAGE = "vn.eleven.ship"
    const val JOIN_PREFIX = "11SHIP-JOIN-KEY-V1"

    private val UUID_RE = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
    private val NONCE_RE = Regex("^[A-Za-z0-9_-]{43}$")
    private val SHA256_RE = Regex("^[0-9a-f]{64}$")
    private val ENVIRONMENT_RE = Regex("^[A-Za-z0-9._-]{1,64}$")

    fun appLabelOf(packageName: String): String? = when (packageName) {
        FOOD_PACKAGE -> "FOOD"
        SHIP_PACKAGE -> "SHIP"
        else -> null
    }

    fun peerPackageOf(ownPackage: String): String? = when (ownPackage) {
        FOOD_PACKAGE -> SHIP_PACKAGE
        SHIP_PACKAGE -> FOOD_PACKAGE
        else -> null
    }

    fun callerAllowed(ownPackage: String, callerPackages: Array<String>?, callerSigners: Set<String>?, ownSigners: Set<String>): Boolean {
        val peer = peerPackageOf(ownPackage) ?: return false
        if (callerPackages == null || callerPackages.size != 1 || callerPackages[0] != peer) return false
        if (callerSigners == null || callerSigners.isEmpty() || ownSigners.isEmpty()) return false
        return callerSigners == ownSigners
    }

    class JoinRequest(
        val environment: String,
        val challengeId: String,
        val nonce: String,
        val targetApp: String,
        val spkiSha256Hex: String,
    )

    fun joinAllowed(
        ownPackage: String,
        ownEnvironment: String,
        request: JoinRequest,
        ownBindingId: String?,
        ownKeyId: String?,
    ): Boolean {
        val ownApp = appLabelOf(ownPackage) ?: return false
        val peerApp = appLabelOf(peerPackageOf(ownPackage) ?: return false) ?: return false
        return ENVIRONMENT_RE.matches(ownEnvironment) &&
            request.environment == ownEnvironment &&
            request.targetApp == peerApp &&
            request.targetApp != ownApp &&
            UUID_RE.matches(request.challengeId) &&
            NONCE_RE.matches(request.nonce) &&
            SHA256_RE.matches(request.spkiSha256Hex) &&
            ownBindingId != null && UUID_RE.matches(ownBindingId) &&
            ownKeyId != null && UUID_RE.matches(ownKeyId)
    }

    fun joinMessage(request: JoinRequest, bindingId: String, authorizerKeyId: String): ByteArray {
        val lines = listOf(
            JOIN_PREFIX,
            request.environment,
            request.challengeId,
            request.nonce,
            request.targetApp,
            request.spkiSha256Hex,
            bindingId,
            authorizerKeyId,
        )
        return lines.joinToString("\n").toByteArray(Charsets.UTF_8)
    }

    fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}
