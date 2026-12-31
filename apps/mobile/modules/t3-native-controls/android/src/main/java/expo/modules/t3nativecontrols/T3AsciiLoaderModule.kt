package expo.modules.t3nativecontrols

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.os.SystemClock
import android.view.View
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView

class T3AsciiLoaderModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3AsciiLoader")

    View(T3AsciiLoaderView::class) {
      Prop("color") { view: T3AsciiLoaderView, value: Int -> view.setColor(value) }
    }
  }
}

/**
 * The braille spinner that marks a working agent, as on desktop. Dots are drawn rather than typed,
 * because not every phone font has braille. Each frame asks for the next one, so a loader that is
 * scrolled away or in a hidden window costs nothing, and all of them share one clock.
 */
class T3AsciiLoaderView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)

  init {
    setWillNotDraw(false)
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  fun setColor(color: Int) {
    paint.color = color
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val now = SystemClock.uptimeMillis()
    val animated = ValueAnimator.areAnimatorsEnabled()
    val dots = FRAMES[if (animated) (now / FRAME_MS % FRAMES.size).toInt() else 0]
    val size = minOf(width, height).toFloat()
    val gap = size * DOT_GAP
    for (dot in 0 until DOTS) {
      if (dots and (1 shl dot) == 0) continue
      canvas.drawCircle(
        width / 2f + (dot / ROWS - 0.5f) * gap,
        height / 2f + (dot % ROWS - 1) * gap,
        size * DOT_RADIUS,
        paint
      )
    }
    if (animated) postInvalidateDelayed(FRAME_MS - now % FRAME_MS)
  }

  private companion object {
    const val FRAME_MS = 80L
    const val ROWS = 3
    const val DOTS = 6
    const val DOT_GAP = 0.29f
    const val DOT_RADIUS = 0.105f

    // ⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏ as Unicode numbers their dots: down the left column, then the right.
    val FRAMES = intArrayOf(
      0b001011,
      0b011001,
      0b111001,
      0b111000,
      0b111100,
      0b110100,
      0b100110,
      0b100111,
      0b000111,
      0b001111
    )
  }
}
