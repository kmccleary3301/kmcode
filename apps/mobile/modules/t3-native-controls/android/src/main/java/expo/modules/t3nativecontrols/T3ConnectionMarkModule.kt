package expo.modules.t3nativecontrols

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.os.SystemClock
import android.view.View
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView
import kotlin.math.PI
import kotlin.math.cos

class T3ConnectionMarkModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3ConnectionMark")

    View(T3ConnectionMarkView::class) {
      Prop("color") { view: T3ConnectionMarkView, value: Int -> view.setColor(value) }
      Prop("kind") { view: T3ConnectionMarkView, value: String -> view.setKind(value) }
    }
  }
}

/**
 * The mark beside a line that says what the app waits for. A connection being made sends a wave out
 * through the Wi-Fi arcs, messages catching up turn the two arrows, a message on its way moves the
 * hand of a clock, and an agent that starts has a ring turn around its logo. Every mark follows the
 * same time, so those on one screen move as one, and one that is out of sight costs nothing.
 */
class T3ConnectionMarkView(context: Context, appContext: AppContext) :
  ExpoView(context, appContext) {
  private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = 2f
    strokeJoin = Paint.Join.ROUND
    strokeCap = Paint.Cap.ROUND
  }
  private var kind = "connecting"

  init {
    setWillNotDraw(false)
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  fun setColor(color: Int) {
    line.color = color
    invalidate()
  }

  fun setKind(value: String) {
    kind = value
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val animated = ValueAnimator.areAnimatorsEnabled()
    val now = SystemClock.uptimeMillis()
    val size = minOf(width, height).toFloat()
    canvas.save()
    canvas.translate((width - size) / 2f, (height - size) / 2f)
    canvas.scale(size / BOX, size / BOX)
    val full = line.alpha
    when (kind) {
      "syncing" -> {
        if (animated) canvas.rotate(now % TURN_MS * -360f / TURN_MS, BOX / 2f, BOX / 2f)
        canvas.drawPath(ARROWS, line)
      }
      "clock" -> {
        canvas.drawCircle(BOX / 2f, BOX / 2f, FACE, line)
        if (animated) canvas.rotate(now % HAND_MS * 360f / HAND_MS, BOX / 2f, BOX / 2f)
        canvas.drawLine(BOX / 2f, BOX / 2f, BOX / 2f, BOX / 2f - HAND, line)
      }
      "starting" -> {
        val width = line.strokeWidth
        line.strokeWidth = RING_WIDTH
        line.alpha = (full * UNLIT).toInt()
        canvas.drawCircle(BOX / 2f, BOX / 2f, RING, line)
        line.alpha = full
        val from = if (animated) now % RING_MS * 360f / RING_MS else 0f
        canvas.drawArc(
          BOX / 2f - RING, BOX / 2f - RING, BOX / 2f + RING, BOX / 2f + RING,
          from - 90f, 90f, false, line
        )
        line.strokeWidth = width
      }
      else -> {
        val at = now % WAVE_MS / WAVE_MS.toFloat()
        for ((ring, path) in ARCS.withIndex()) {
          line.alpha = if (animated) (full * lit(at - ring * STEP)).toInt() else full
          canvas.drawPath(path, line)
        }
        line.alpha = full
      }
    }
    canvas.restore()
    if (animated) postInvalidateOnAnimation()
  }

  private companion object {
    const val BOX = 24f
    const val TURN_MS = 1400L
    const val WAVE_MS = 1600L
    const val HAND_MS = 2000L
    const val RING_MS = 1000L

    const val FACE = 9.4f
    const val HAND = 5.4f
    const val RING = 11.25f
    const val RING_WIDTH = 1.5f

    /** How much later each arc lights up than the one inside it, as part of a wave. */
    const val STEP = 0.14f
    const val LIT = 0.58f
    const val UNLIT = 0.3f

    /** Up and down once in the first part of the wave, then a rest. */
    fun lit(at: Float): Float {
      if (at <= 0f || at >= LIT) return UNLIT
      return UNLIT + (1f - UNLIT) * (1f - cos(at / LIT * 2f * PI.toFloat())) / 2f
    }

    fun arc(radius: Float) = Path().apply {
      addArc(12f - radius, 18f - radius, 12f + radius, 18f + radius, 225f, 90f)
    }

    val ARCS = listOf(
      Path().apply {
        moveTo(12f, 18f)
        lineTo(12.01f, 18f)
      },
      arc(4f),
      arc(8f),
      arc(12f)
    )

    val ARROWS = Path().apply {
      addArc(3.9f, 3.9f, 20.1f, 20.1f, 353f, -151f)
      moveTo(4f, 5f)
      lineTo(4f, 9f)
      lineTo(8f, 9f)
      addArc(3.9f, 3.9f, 20.1f, 20.1f, 173f, -151f)
      moveTo(20f, 19f)
      lineTo(20f, 15f)
      lineTo(16f, 15f)
    }
  }
}
