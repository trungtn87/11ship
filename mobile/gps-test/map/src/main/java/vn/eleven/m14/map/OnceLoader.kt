package vn.eleven.m14.map

class OnceLoader<T : Any> {
    private val lock = Any()
    private var value: T? = null

    fun get(load: () -> T): T = synchronized(lock) { value ?: load().also { value = it } }

    fun isLoaded(): Boolean = synchronized(lock) { value != null }
}
