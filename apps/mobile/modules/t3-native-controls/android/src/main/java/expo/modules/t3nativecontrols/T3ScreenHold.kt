package expo.modules.t3nativecontrols

import android.app.Activity
import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.view.animation.DecelerateInterpolator
import android.widget.ImageView

/** Covers the window with a picture of itself while a new look is drawn beneath, then fades it. */
internal class T3ScreenHold {
  private var cover: View? = null

  fun hold(activity: Activity?, done: () -> Unit) {
    val window = activity?.window
    val root = window?.decorView as? ViewGroup
    if (
      root == null || root.width == 0 || root.height == 0 ||
      Build.VERSION.SDK_INT < Build.VERSION_CODES.O
    ) {
      return done()
    }
    val picture = Bitmap.createBitmap(root.width, root.height, Bitmap.Config.ARGB_8888)
    PixelCopy.request(
      window,
      picture,
      { result ->
        if (result == PixelCopy.SUCCESS) show(root, picture)
        done()
      },
      Handler(Looper.getMainLooper())
    )
  }

  private fun show(root: ViewGroup, picture: Bitmap) {
    cover?.let(root.overlay::remove)
    val view = ImageView(root.context)
    view.setImageBitmap(picture)
    view.layout(0, 0, root.width, root.height)
    root.overlay.add(view)
    cover = view
    // The look may turn out to be the same one, and then nothing asks for it to go.
    view.postDelayed({ if (cover === view) release() }, LIMIT_MS)
  }

  fun release() {
    val view = cover ?: return
    val root = view.rootView as? ViewGroup ?: return
    cover = null
    view.animate()
      .alpha(0f)
      // Native bars and text pick up their colors a frame or two after React's own views.
      .setStartDelay(SETTLE_MS)
      .setDuration(FADE_MS)
      .setInterpolator(DecelerateInterpolator())
      .withEndAction { root.overlay.remove(view) }
  }

  private companion object {
    const val LIMIT_MS = 700L
    const val SETTLE_MS = 50L
    const val FADE_MS = 200L
  }
}
