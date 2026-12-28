// Runs LaunchDarkly's real Android SDK on the JVM with Robolectric (an Android framework
// stand-in), pointed at a local LaunchLightly. See tests/contract/android/README.md.
plugins {
    id("com.android.library") version "8.7.3"
}

android {
    namespace = "dev.launchlightly.contract"
    compileSdk = 34
    defaultConfig { minSdk = 21 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all {
                it.systemProperty("launchlightly.state", System.getenv("LAUNCHLIGHTLY_ANDROID_STATE") ?: "")
                it.testLogging { events("passed", "failed"); showStandardStreams = true; exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
            }
        }
    }
}

dependencies {
    implementation("com.launchdarkly:launchdarkly-android-client-sdk:5.20.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.14.1")
    testImplementation("androidx.test:core:1.6.1")
}
