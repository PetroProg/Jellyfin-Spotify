import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val localProps = Properties().apply {
    val f = rootProject.file("local.properties")
    if (f.exists()) {
        f.inputStream().use { load(it) }
    }
}

val keystoreProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) {
        f.inputStream().use { load(it) }
    }
}

val releaseStoreFile = (
    System.getenv("JELLYFY_KEYSTORE_PATH")
        ?: keystoreProps.getProperty("storeFile")
        ?: ""
).trim()
val releaseStorePassword = (
    System.getenv("JELLYFY_KEYSTORE_PASSWORD")
        ?: keystoreProps.getProperty("storePassword")
        ?: ""
).trim()
val releaseKeyAlias = (
    System.getenv("JELLYFY_KEY_ALIAS")
        ?: keystoreProps.getProperty("keyAlias")
        ?: ""
).trim()
val releaseKeyPassword = (
    System.getenv("JELLYFY_KEY_PASSWORD")
        ?: keystoreProps.getProperty("keyPassword")
        ?: releaseStorePassword
).trim()
val hasReleaseSigning = releaseStoreFile.isNotEmpty() &&
    file(releaseStoreFile).exists() &&
    releaseStorePassword.isNotEmpty() &&
    releaseKeyAlias.isNotEmpty()

val defaultServerUrl = (
    System.getenv("JELLYFY_SERVER_URL")
        ?: localProps.getProperty("jellyfy.serverUrl")
        ?: ""
).trim().trimEnd('/')

android {
    namespace = "com.jellyfy.android"
    compileSdk = 35
    buildToolsVersion = "35.0.0"

    defaultConfig {
        applicationId = "com.jellyfy.android"
        minSdk = 26
        targetSdk = 35
        versionCode = 4
        versionName = "1.0.3"

        buildConfigField(
            "String",
            "DEFAULT_SERVER_URL",
            "\"${defaultServerUrl.replace("\\", "\\\\").replace("\"", "\\\"")}\""
        )
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(releaseStoreFile)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
                enableV1Signing = true
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            signingConfig = if (hasReleaseSigning) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
        }
        debug {
            isMinifyEnabled = false
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    // AndroidX Media3 (ExoPlayer + MediaSessionService + OkHttp DataSource)
    val media3Version = "1.5.1"
    implementation("androidx.media3:media3-exoplayer:$media3Version")
    implementation("androidx.media3:media3-session:$media3Version")
    implementation("androidx.media3:media3-datasource-okhttp:$media3Version")
    implementation("androidx.media3:media3-ui:$media3Version")

    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
