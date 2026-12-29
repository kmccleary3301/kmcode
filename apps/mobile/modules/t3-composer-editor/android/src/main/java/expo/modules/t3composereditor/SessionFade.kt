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
import android.view.View
import android.view.ViewGroup
import android.view.animation.LinearInterpolator
import android.view.animation.PathInterpolator
import com.facebook.react.bridge.UiThreadUtil
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

/**
 * Keeps the session the reader leaves on the screen, as a picture, until the next one has its page.
 * Then the old one fades out and the new one in, and no empty page or loading bars show in between.
 * The title and the messages wait for the old ones to go, so no two texts are read over each other.
 * What both sessions share stands still.
 */
internal object SessionFade {
  /** After this the reader sees the next session load. */
  private const val HOLD_MS = 350L
  private const val OUT_MS = 120f
  private const val WAIT_MS = 40f
  private const val IN_MS = 180f
  private const val COPY_LIMIT_MS = 60L
  private const val PAGE = "session-page"

  private val ease = PathInterpolator(0.23f, 1f, 0.32f, 1f)
  private val copier by lazy { Handler(HandlerThread("session-fade").apply { start() }.looper) }
  private var picture: Picture? = null

  private class Picture(val host: ViewGroup, val drawable: BitmapDrawable) {
    val letGo = Runnable { uncover() }
    val arriving = mutableListOf<View>()
    var fade: ValueAnimator? = null

    fun show(time: Float) {
      drawable.alpha = 255 - (ease.getInterpolation((time / OUT_MS).coerceAtMost(1f)) * 255).roundToInt()
      val shown = ease.getInterpolation(((time - WAIT_MS) / IN_MS).coerceIn(0f, 1f))
      for (view in arriving) view.alpha = shown
    }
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
    findPages(leaving.host, leaving.arriving)
    // Without a layer of its own, a widget's page ignores the fade.
    for (view in leaving.arriving) view.setLayerType(View.LAYER_TYPE_HARDWARE, null)
    leaving.show(0f)
    leaving.fade = ValueAnimator.ofFloat(0f, WAIT_MS + IN_MS).apply {
      duration = (WAIT_MS + IN_MS).toLong()
      interpolator = LinearInterpolator()
      addUpdateListener { leaving.show(it.animatedValue as Float) }
      addListener(object : AnimatorListenerAdapter() {
        override fun onAnimationEnd(animation: Animator) {
          if (picture === leaving) remove()
        }
      })
      start()
    }
  }

  private fun findPages(view: View, found: MutableList<View>) {
    if (view.visibility != View.VISIBLE) return
    if (view.getTag(com.facebook.react.R.id.view_tag_native_id) == PAGE) {
      found.add(view)
    } else if (view is ViewGroup) {
      for (index in 0 until view.childCount) findPages(view.getChildAt(index), found)
    }
  }

  private fun remove() {
    val gone = picture ?: return
    picture = null
    gone.host.removeCallbacks(gone.letGo)
    gone.host.overlay.remove(gone.drawable)
    gone.fade?.cancel()
    for (view in gone.arriving) {
      view.alpha = 1f
      view.setLayerType(View.LAYER_TYPE_NONE, null)
    }
  }
}
