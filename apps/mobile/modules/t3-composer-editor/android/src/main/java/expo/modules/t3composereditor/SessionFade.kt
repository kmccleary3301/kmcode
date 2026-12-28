package expo.modules.t3composereditor

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.app.Activity
import android.graphics.Bitmap
import android.graphics.drawable.BitmapDrawable
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.view.PixelCopy
import android.view.ViewGroup
import android.view.animation.PathInterpolator
import com.facebook.react.bridge.UiThreadUtil
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Keeps the session the reader leaves on the screen, as a picture, until the next one has its page.
 * Then the one fades into the other, and no empty page or loading bars show in between.
 */
internal object SessionFade {
  /** After this the reader sees the next session load. */
  private const val HOLD_MS = 350L
  private const val FADE_MS = 180L
  private const val COPY_LIMIT_MS = 60L

  private val copier by lazy { Handler(HandlerThread("session-fade").apply { start() }.looper) }
  private var picture: Picture? = null

  private class Picture(val host: ViewGroup, val drawable: BitmapDrawable) {
    val letGo = Runnable { uncover() }
    var fade: ValueAnimator? = null
  }

  /** Whether the last session still stands in for the next. */
  val covers get() = picture?.let { it.fade == null } == true

  /** Called by JavaScript right before it changes the session, so it has to wait for the pixels. */
  fun cover(activity: Activity?): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || !ValueAnimator.areAnimatorsEnabled()) return false
    val window = activity?.window ?: return false
    val host = window.decorView as? ViewGroup ?: return false
    if (host.width == 0 || host.height == 0 || !host.isShown) return false
    val bitmap = Bitmap.createBitmap(host.width, host.height, Bitmap.Config.ARGB_8888)
    val copied = CountDownLatch(1)
    var status = PixelCopy.ERROR_UNKNOWN
    try {
      PixelCopy.request(window, bitmap, {
        status = it
        copied.countDown()
      }, copier)
    } catch (_: IllegalArgumentException) {
      // The window has not drawn yet, so there is nothing to keep.
      return false
    }
    if (!copied.await(COPY_LIMIT_MS, TimeUnit.MILLISECONDS) || status != PixelCopy.SUCCESS) return false
    UiThreadUtil.runOnUiThread {
      remove()
      val drawable = BitmapDrawable(host.resources, bitmap)
      drawable.setBounds(0, 0, bitmap.width, bitmap.height)
      picture = Picture(host, drawable).also {
        host.overlay.add(drawable)
        host.postDelayed(it.letGo, HOLD_MS)
      }
    }
    return true
  }

  fun uncover() {
    val leaving = picture ?: return
    if (leaving.fade != null) return
    leaving.host.removeCallbacks(leaving.letGo)
    leaving.fade = ValueAnimator.ofInt(255, 0).apply {
      duration = FADE_MS
      interpolator = PathInterpolator(0.23f, 1f, 0.32f, 1f)
      addUpdateListener { leaving.drawable.alpha = it.animatedValue as Int }
      addListener(object : AnimatorListenerAdapter() {
        override fun onAnimationEnd(animation: Animator) {
          if (picture === leaving) remove()
        }
      })
      start()
    }
  }

  private fun remove() {
    val gone = picture ?: return
    picture = null
    gone.host.removeCallbacks(gone.letGo)
    gone.host.overlay.remove(gone.drawable)
    gone.fade?.cancel()
  }
}
