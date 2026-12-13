package vn.eleven.n11

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

class N11KeyException(val code: String) : Exception(code)

class N11DeviceKeys {
    private fun store(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    fun exists(): Boolean = store().containsAlias(KEY_ALIAS)

    fun delete() {
        val s = store()
        if (s.containsAlias(KEY_ALIAS)) s.deleteEntry(KEY_ALIAS)
    }

    fun publicKeySpki(): String {
        val cert = store().getCertificate(KEY_ALIAS) ?: throw N11KeyException("NO_KEY")
        return Base64.encodeToString(cert.publicKey.encoded, Base64.NO_WRAP)
    }

    fun chain(): List<String> {
        val certificates = store().getCertificateChain(KEY_ALIAS) ?: throw N11KeyException("NO_KEY")
        return certificates.map { Base64.encodeToString(it.encoded, Base64.NO_WRAP) }
    }

    fun generate(challengeBase64Url: String) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) throw N11KeyException("UNSUPPORTED")
        val challenge = Base64.decode(challengeBase64Url, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        if (challenge.size != 32) throw N11KeyException("FAILED")
        delete()
        try {
            create(challenge, strongBox = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P)
        } catch (e: StrongBoxUnavailableException) {
            create(challenge, strongBox = false)
        } catch (e: java.security.ProviderException) {
            delete()
            try {
                create(challenge, strongBox = false)
            } catch (inner: Exception) {
                delete()
                throw N11KeyException("UNSUPPORTED")
            }
        }
        if (!insideSecureHardware() || (store().getCertificateChain(KEY_ALIAS)?.size ?: 0) < 2) {
            delete()
            throw N11KeyException("UNSUPPORTED")
        }
    }

    private fun create(challenge: ByteArray, strongBox: Boolean) {
        val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
        val builder = KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setAttestationChallenge(challenge)
        if (strongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            builder.setIsStrongBoxBacked(true)
        }
        generator.initialize(builder.build())
        generator.generateKeyPair()
    }

    @Suppress("DEPRECATION")
    private fun insideSecureHardware(): Boolean {
        val key = store().getKey(KEY_ALIAS, null) as? PrivateKey ?: return false
        val info = KeyFactory.getInstance(key.algorithm, "AndroidKeyStore").getKeySpec(key, KeyInfo::class.java)
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            info.securityLevel == KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT || info.securityLevel == KeyProperties.SECURITY_LEVEL_STRONGBOX
        } else {
            info.isInsideSecureHardware
        }
    }

    fun sign(message: ByteArray): String {
        val key = store().getKey(KEY_ALIAS, null) as? PrivateKey ?: throw N11KeyException("NO_KEY")
        val signature = Signature.getInstance("SHA256withECDSA")
        signature.initSign(key)
        signature.update(message)
        return Base64.encodeToString(signature.sign(), Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    companion object {
        const val KEY_ALIAS = "n11_device_key"
    }
}
