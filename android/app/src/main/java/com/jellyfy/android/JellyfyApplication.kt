package com.jellyfy.android

import android.app.Application
import com.jellyfy.android.audio.AudioCacheHolder

class JellyfyApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        AudioCacheHolder.init(this)
    }
}
