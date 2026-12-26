package expo.modules.t3nativecontrols

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.os.SystemClock
import android.view.View
import android.view.animation.PathInterpolator
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView

class T3MonitoringEyeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3MonitoringEye")

    View(T3MonitoringEyeView::class) {
      Prop("color") { view: T3MonitoringEyeView, value: Int -> view.setColor(value) }
    }
  }
}

/**
 * The eye that marks a thread whose background work is being watched, as on desktop. It glances
 * down and to the sides now and then. Frames are drawn only while it moves, and each eye starts
 * at its own place in the round, so a list of them never looks around in step.
 */
class T3MonitoringEyeView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = 1.3f
    strokeJoin = Paint.Join.ROUND
  }
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val ease = PathInterpolator(0.65f, 0f, 0.35f, 1f)
  private val start = SystemClock.uptimeMillis() - (System.identityHashCode(this) % FIRST_REST_MS)

  init {
    setWillNotDraw(false)
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  fun setColor(color: Int) {
    line.color = color
    fill.color = color
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    var x = 0f
    var y = 0f
    var lid = 1f
    if (ValueAnimator.areAnimatorsEnabled()) {
      val now = (SystemClock.uptimeMillis() - start) % ROUND.last().at
      val next = ROUND.indexOfFirst { it.at > now }
      val from = ROUND[next - 1]
      val to = ROUND[next]
      val part = ease.getInterpolation((now - from.at).toFloat() / (to.at - from.at))
      x = from.x + (to.x - from.x) * part
      y = from.y + (to.y - from.y) * part
      lid = from.lid + (to.lid - from.lid) * part
      if (from.rests(to)) postInvalidateDelayed(to.at - now) else postInvalidateOnAnimation()
    }
    val size = minOf(width, height).toFloat()
    canvas.save()
    canvas.translate((width - size) / 2f, (height - size) / 2f)
    canvas.scale(size / BOX, size / BOX)
    canvas.scale(1f, lid, CENTER, CENTER)
    canvas.drawPath(LIDS, line)
    canvas.drawCircle(CENTER + x, CENTER + y, 2.1f, fill)
    canvas.restore()
  }

  private class Pose(val at: Long, val x: Float, val y: Float, val lid: Float) {
    fun rests(next: Pose) = x == next.x && y == next.y && lid == next.lid
  }

  private class Look(val x: Float, val y: Float, val holdMs: Long)

  private companion object {
    const val BOX = 16f
    const val CENTER = 8f
    const val TURN_MS = 190L
    const val BLINK_MS = 180L
    const val FIRST_REST_MS = 2600

    // A rest, then the looks that end it.
    val GLANCES = listOf(
      2600L to listOf(Look(0f, 1.4f, 900L)),
      4300L to listOf(Look(-2.5f, 0f, 620L), Look(2.5f, 0f, 780L)),
      3400L to listOf(Look(0f, 1.4f, 640L), Look(2.3f, 0.8f, 560L)),
      5600L to listOf(Look(2.5f, 0f, 520L), Look(-2.5f, 0f, 700L))
    )

    val ROUND: List<Pose> = buildList {
      var at = 0L
      fun pose(waitMs: Long, x: Float, y: Float, lid: Float = 1f - y * 0.1f) {
        at += waitMs
        add(Pose(at, x, y, lid))
      }
      pose(0L, 0f, 0f)
      for ((rest, looks) in GLANCES) {
        pose(rest, 0f, 0f)
        for (look in looks) {
          pose(TURN_MS, look.x, look.y)
          pose(look.holdMs, look.x, look.y)
        }
        pose(TURN_MS, 0f, 0f)
        pose(BLINK_MS * 45 / 100, 0f, 0f, 0.16f)
        pose(BLINK_MS * 55 / 100, 0f, 0f)
      }
    }

    val LIDS = Path().apply {
      moveTo(1.4f, 8f)
      cubicTo(3.1f, 5f, 5.3f, 3.5f, 8f, 3.5f)
      cubicTo(10.7f, 3.5f, 12.9f, 5f, 14.6f, 8f)
      cubicTo(12.9f, 11f, 10.7f, 12.5f, 8f, 12.5f)
      cubicTo(5.3f, 12.5f, 3.1f, 11f, 1.4f, 8f)
      close()
    }
  }
}
