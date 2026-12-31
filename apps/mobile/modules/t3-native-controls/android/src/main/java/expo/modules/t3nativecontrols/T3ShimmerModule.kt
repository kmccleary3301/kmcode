package expo.modules.t3nativecontrols

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Shader
import android.os.SystemClock
import androidx.core.graphics.ColorUtils
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView

class T3ShimmerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3Shimmer")

    View(T3ShimmerView::class) {
      Prop("color") { view: T3ShimmerView, value: Int -> view.setColor(value) }
      Prop("active") { view: T3ShimmerView, value: Boolean -> view.setActive(value) }
      Prop("contentStart") { view: T3ShimmerView, value: Float -> view.setContentStart(value) }
      Prop("contentEnd") { view: T3ShimmerView, value: Float -> view.setContentEnd(value) }
    }
  }
}

/**
 * Sweeps a band of [color] through whatever its children draw. It recolors their pixels as they are
 * drawn, so it needs no second copy of the row, and it follows the display's frame rate. Every sweep
 * reads one clock: a row that is replaced mid-sweep carries on where the old one was.
 */
class T3ShimmerView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val density = resources.displayMetrics.density
  private val band = BAND_DP * density
  private val paint = Paint().apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_ATOP) }
  private val position = Matrix()
  private var active = false
  private var start = 0f
  private var end = 0f

  fun setColor(color: Int) {
    val colors = IntArray(ALPHAS.size) { ColorUtils.setAlphaComponent(color, (ALPHAS[it] * 255).toInt()) }
    paint.shader = LinearGradient(0f, 0f, band, 0f, colors, STOPS, Shader.TileMode.CLAMP)
    invalidate()
  }

  fun setActive(value: Boolean) {
    active = value
    invalidate()
  }

  fun setContentStart(value: Float) {
    start = value * density
    invalidate()
  }

  fun setContentEnd(value: Float) {
    end = value * density
    invalidate()
  }

  override fun dispatchDraw(canvas: Canvas) {
    if (!active || end <= start || !ValueAnimator.areAnimatorsEnabled()) {
      super.dispatchDraw(canvas)
      return
    }
    val time = SystemClock.uptimeMillis() % CYCLE_MS
    if (time >= SWEEP_MS) {
      super.dispatchDraw(canvas)
      postInvalidateDelayed(CYCLE_MS - time)
      return
    }
    val left = start - band + (end - start + band) * time / SWEEP_MS
    val layer = canvas.saveLayer(0f, 0f, width.toFloat(), height.toFloat(), null)
    super.dispatchDraw(canvas)
    position.setTranslate(left, 0f)
    paint.shader?.setLocalMatrix(position)
    canvas.drawRect(maxOf(start, left), 0f, minOf(end, left + band), height.toFloat(), paint)
    canvas.restoreToCount(layer)
    postInvalidateOnAnimation()
  }

  private companion object {
    const val BAND_DP = 72f
    const val SWEEP_MS = 1_350L
    const val CYCLE_MS = 2_800L
    val STOPS = floatArrayOf(0f, 0.15f, 0.35f, 0.5f, 0.65f, 0.85f, 1f)
    val ALPHAS = floatArrayOf(0f, 0.12f, 0.55f, 1f, 0.55f, 0.12f, 0f)
  }
}
