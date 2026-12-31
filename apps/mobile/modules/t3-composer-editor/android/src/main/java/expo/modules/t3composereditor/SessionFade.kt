package expo.modules.t3composereditor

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
import android.view.animation.AnimationUtils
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
  /** This long after the next session is up without its page, the reader sees it load. */
  private const val HOLD_MS = 350L
  /** Until it is up, the last session is what the window shows behind the picture as well. */
  private const val MOUNT_LIMIT_MS = 2000L
  // `PAGE_FADE` in page-transitions.ts, at normal speed.
  private const val OUT_MS = 220f
  private const val WAIT_MS = 80f
  private const val IN_MS = 360f
  private const val COPY_LIMIT_MS = 60L
  private const val LONGEST_FRAME_MS = 34L
  private const val SETTLE_LIMIT_MS = 200L
  private const val PAGE = "session-page"

  private val leave = PathInterpolator(0.4f, 0f, 0.2f, 1f)
  private val arrive = PathInterpolator(0.33f, 1f, 0.68f, 1f)
  private val copier by lazy { Handler(HandlerThread("session-fade").apply { start() }.looper) }
  private var picture: Picture? = null

  private class Picture(val host: ViewGroup, val drawable: BitmapDrawable, length: Float) {
    private val out = OUT_MS * length
    private val wait = WAIT_MS * length
    private val into = IN_MS * length
    val letGo = Runnable { uncover() }
    val arriving = mutableListOf<View>()
    var fading = false
      private set
    private var startedAt = 0L
    private var drawnAt = 0L
    private var time = 0f

    /**
     * The frames that lay out the new page can take as long as the fade. It starts on the first
     * quick one, and what a slow one takes later does not count.
     */
    private val step = object : Runnable {
      override fun run() {
        val now = AnimationUtils.currentAnimationTimeMillis()
        val passed = now - drawnAt
        drawnAt = now
        val settling = time == 0f && passed > LONGEST_FRAME_MS && now - startedAt < SETTLE_LIMIT_MS
        if (!settling) time += minOf(passed, LONGEST_FRAME_MS)
        show(time)
        if (time < wait + into) host.postOnAnimation(this)
        else if (picture === this@Picture) remove()
      }
    }

    fun start() {
      fading = true
      startedAt = AnimationUtils.currentAnimationTimeMillis()
      drawnAt = startedAt
      show(0f)
      host.postOnAnimation(step)
    }

    fun stop() {
      host.removeCallbacks(letGo)
      host.removeCallbacks(step)
    }

    private fun show(time: Float) {
      drawable.alpha = 255 - (leave.getInterpolation((time / out).coerceAtMost(1f)) * 255).roundToInt()
      val shown = arrive.getInterpolation(((time - wait) / into).coerceIn(0f, 1f))
      for (view in arriving) view.alpha = shown
    }
  }

  /** Whether the last session still stands in for the next. */
  val covers get() = picture?.fading == false

  /** Called by JavaScript right before it changes the session, so it has to wait for the pixels. */
  fun cover(activity: Activity?, length: Float): Boolean {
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
      picture = Picture(host, drawable, length).also {
        host.overlay.add(drawable)
        host.postDelayed(it.letGo, MOUNT_LIMIT_MS)
      }
    }
    return true
  }

  /** The next session has replaced the last one behind the picture. */
  fun mounted() {
    val leaving = picture ?: return
    if (leaving.fading) return
    leaving.host.removeCallbacks(leaving.letGo)
    leaving.host.postDelayed(leaving.letGo, HOLD_MS)
  }

  fun uncover() {
    val leaving = picture ?: return
    if (leaving.fading) return
    leaving.host.removeCallbacks(leaving.letGo)
    findPages(leaving.host, leaving.arriving)
    // Without a layer of its own, a widget's page ignores the fade.
    for (view in leaving.arriving) view.setLayerType(View.LAYER_TYPE_HARDWARE, null)
    leaving.start()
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
    gone.stop()
    gone.host.overlay.remove(gone.drawable)
    for (view in gone.arriving) {
      view.alpha = 1f
      view.setLayerType(View.LAYER_TYPE_NONE, null)
    }
  }
}
