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

class T3MonitoringEyeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3MonitoringEye")

    View(T3MonitoringEyeView::class) {
      Prop("color") { view: T3MonitoringEyeView, value: Int -> view.setColor(value) }
    }
  }
}

/**
 * The eye that marks a thread whose background work is being watched, as on desktop. It looks
 * around and blinks now and then. Frames are drawn only while it moves, and each eye starts at
 * its own place in the round, so a list of them never moves in step.
 */
class T3MonitoringEyeView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = 2f
    strokeJoin = Paint.Join.ROUND
  }
  private val lids = Path()
  private val start = SystemClock.uptimeMillis() - (System.identityHashCode(this) % FIRST_REST_MS)

  init {
    setWillNotDraw(false)
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  fun setColor(color: Int) {
    line.color = color
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    var pose = REST
    if (ValueAnimator.areAnimatorsEnabled()) {
      val now = (SystemClock.uptimeMillis() - start) % ROUND.last().at
      val next = ROUND.indexOfFirst { it.at > now }
      val from = ROUND[next - 1]
      val to = ROUND[next]
      if (from.pose == to.pose) {
        pose = from.pose
        postInvalidateDelayed(to.at - now)
      } else {
        pose = from.pose.toward(to.pose, (now - from.at).toFloat() / (to.at - from.at))
        postInvalidateOnAnimation()
      }
    }
    val size = minOf(width, height).toFloat()
    canvas.save()
    canvas.translate((width - size) / 2f, (height - size) / 2f)
    canvas.scale(size / BOX, size / BOX)
    pose.outline(lids)
    canvas.drawPath(lids, line)
    canvas.clipPath(lids)
    canvas.drawCircle(CENTER + pose.x, CENTER + pose.y, 3f, line)
    canvas.restore()
  }

  /** Where the eye looks, from its center, and how high its lids stand. */
  private data class Pose(val x: Float, val y: Float, val upper: Float, val lower: Float) {
    fun toward(to: Pose, part: Float): Pose {
      val eased = part * part * (3f - 2f * part)
      fun mix(a: Float, b: Float) = a + (b - a) * eased
      return Pose(mix(x, to.x), mix(y, to.y), mix(upper, to.upper), mix(lower, to.lower))
    }

    fun outline(path: Path) {
      val above = CENTER + (upper - CENTER) * 0.62f
      val below = CENTER + (lower - CENTER) * 0.62f
      path.rewind()
      path.moveTo(2.1f, CENTER)
      path.cubicTo(3.75f, above, 7.65f, upper, CENTER, upper)
      path.cubicTo(16.35f, upper, 20.25f, above, 21.9f, CENTER)
      path.cubicTo(20.25f, below, 16.35f, lower, CENTER, lower)
      path.cubicTo(7.65f, lower, 3.75f, below, 2.1f, CENTER)
      path.close()
    }
  }

  private class Mark(val at: Long, val pose: Pose)

  private class Move(val to: Pose, val moveMs: Long, val holdMs: Long)

  private companion object {
    const val BOX = 24f
    const val CENTER = 12f
    const val TURN_MS = 170L
    const val FIRST_REST_MS = 2600

    val REST = Pose(0f, 0f, 5f, 19f)

    // Both lids on one line, so a closed eye keeps the weight of an open one.
    val SHUT = Pose(0f, 0f, 15f, 15f)
    val DOWN = Pose(0f, 2f, 7f, 19f)
    val DOWN_RIGHT = Pose(3.2f, 1.4f, 6.2f, 19f)
    val LEFT = REST.copy(x = -3.4f)
    val RIGHT = REST.copy(x = 3.4f)
    val BLINK = listOf(Move(SHUT, 90L, 30L), Move(REST, 150L, 0L))

    // A rest, then the moves that end it.
    val ROUNDS = listOf(
      2600L to BLINK,
      3200L to listOf(Move(DOWN, TURN_MS, 900L)) + BLINK,
      4300L to listOf(Move(LEFT, TURN_MS, 620L), Move(RIGHT, TURN_MS, 780L)) + BLINK,
      3400L to BLINK + BLINK,
      2900L to listOf(Move(DOWN, TURN_MS, 640L), Move(DOWN_RIGHT, TURN_MS, 560L)) + BLINK,
      4800L to listOf(Move(RIGHT, TURN_MS, 520L), Move(LEFT, TURN_MS, 700L)) + BLINK
    )

    val ROUND: List<Mark> = buildList {
      var at = 0L
      fun mark(waitMs: Long, pose: Pose) {
        at += waitMs
        add(Mark(at, pose))
      }
      mark(0L, REST)
      for ((rest, moves) in ROUNDS) {
        mark(rest, REST)
        for (move in moves) {
          mark(move.moveMs, move.to)
          if (move.holdMs > 0L) mark(move.holdMs, move.to)
        }
      }
    }
  }
}
