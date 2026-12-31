package expo.modules.t3nativecontrols

import android.text.TextPaint
import android.text.style.MetricAffectingSpan
import com.facebook.react.ReactPackage
import com.facebook.react.ViewManagerOnDemandReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager
import com.facebook.react.views.text.ReactTextView
import com.facebook.react.views.text.ReactTextViewManager

/**
 * Replaces React Native's `<Text>` manager. TextView reserves room for a line's "…" with its own
 * typeface, and React Native leaves that at the system font while the text itself uses the app's.
 * Anthropic Sans draws "…" half again as wide as Roboto, so its last dot was cut off.
 *
 * Must come before MainReactPackage in the package list; withAndroidTextTypeface adds it there.
 */
class T3TextPackage : ReactPackage, ViewManagerOnDemandReactPackage {
  @Deprecated("React Native keeps this in the interface for packages without on-demand modules")
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    emptyList()

  override fun createViewManagers(
    reactContext: ReactApplicationContext,
  ): List<ViewManager<in Nothing, in Nothing>> = listOf(T3TextViewManager())

  override fun getViewManagerNames(reactContext: ReactApplicationContext): Collection<String> =
    listOf(ReactTextViewManager.REACT_CLASS)

  override fun createViewManager(
    reactContext: ReactApplicationContext,
    viewManagerName: String,
  ): ViewManager<in Nothing, in Nothing>? =
    if (viewManagerName == ReactTextViewManager.REACT_CLASS) T3TextViewManager() else null
}

private class T3TextViewManager : ReactTextViewManager() {
  // Views mount on the UI thread only, so one paint serves every text.
  private val scratch = TextPaint()

  override fun updateExtraData(view: ReactTextView, extraData: Any) {
    val text = view.spanned
    if (!text.isNullOrEmpty()) {
      scratch.typeface = null
      for (span in text.getSpans(0, 1, MetricAffectingSpan::class.java)) {
        span.updateMeasureState(scratch)
      }
      view.typeface = scratch.typeface
    }
    super.updateExtraData(view, extraData)
  }
}
