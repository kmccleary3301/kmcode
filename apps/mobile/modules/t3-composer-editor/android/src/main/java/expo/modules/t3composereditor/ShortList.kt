package expo.modules.t3composereditor

import android.view.View
import android.view.ViewGroup
import android.view.animation.AnimationUtils
import android.widget.ScrollView
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.withSign
import kotlin.math.roundToInt

/**
 * A list shorter than the screen sits on its bottom edge, under empty space. A new line or the
 * keyboard takes some of that space at once, which would move every row in one frame. A longer list
 * that follows a reply scrolls to its new end just as suddenly.
 *
 * This holds the rows back and lets them go on a spring. It keeps its speed when the next line comes
 * before the last has settled, and has a top speed, so that nobody loses their place to a table.
 */
internal class SpaceEase(private val rows: Rows) {
  /** How far the rows are from their place, and how fast that changes each second. */
  private var offset = 0f
  private var speed = 0f
  private var steppedAt = 0L

  /** The content is drawn away from its place. */
  private var placed = false

  fun reset(content: View? = null) {
    content?.translationY = 0f
    offset = 0f
    placed = false
  }

  /** A drag starts at the pixels the reader sees, even halfway through a follow. */
  fun takeOver(list: ScrollView) {
    if (!placed || offset == 0f) return
    val content = list.getChildAt(0) ?: return
    val before = list.scrollY
    list.scrollBy(0, -offset.roundToInt())
    rows.exchanged(list.scrollY - before)
    reset(content)
  }

  /** Keeps the rows where they are although their place went up by [distance]. */
  fun hold(distance: Float) {
    if (distance == 0f) return
    if (offset == 0f) {
      speed = 0f
      steppedAt = AnimationUtils.currentAnimationTimeMillis()
    }
    offset += distance
  }

  /** Translation only represents forward travel still to be drawn. If a provisional
   * row shrinks, cancel that much travel. Never save a negative resting position. */
  fun step(
    content: ViewGroup,
    density: Float,
    anchor: Int = visibleJump(content)
  ): Boolean {
    val movement = anchor + rows.scrolled
    if (movement < 0) offset = maxOf(0f, offset + movement)
    val jump = maxOf(0, movement)
    // The list has already landed. Never translate a new viewport back over
    // recycled history, even when several smaller updates built up the gap.
    val list = content.parent as? ScrollView
    if (list != null &&
        offset + jump >= list.height - list.paddingBottom - list.paddingTop) {
      reset(content)
      return false
    }
    if (offset != 0f) glide(density)
    if (abs(jump) > 1) hold(jump.toFloat())
    if (placed || offset != 0f) content.translationY = offset
    placed = offset != 0f
    return offset != 0f
  }

  private fun glide(density: Float) {
    val now = AnimationUtils.currentAnimationTimeMillis()
    val seconds = minOf(now - steppedAt, LONGEST_FRAME_MS) / 1000f
    steppedAt = now
    val before = offset
    val decay = exp(-SPRING * seconds)
    val pull = speed + SPRING * offset
    val wanted = (speed - SPRING * pull * seconds) * decay
    val limit = minOf(abs(speed) + SPEED_UP_DP * density * seconds, TOP_SPEED_DP * density)
    if (abs(wanted) > limit) {
      speed = limit.withSign(wanted)
      offset += speed * seconds
    } else {
      speed = wanted
      offset = (offset + pull * seconds) * decay
    }
    if (before * offset <= 0f || abs(offset) < REST_PX) offset = 0f
  }

  // Use the previous viewport, in its previous order. A recycled cell can
  // move from anywhere in the list to the first position in the new window.
  // It was never on screen there and cannot tell us how the transcript moved.
  fun visibleJump(content: ViewGroup): Int {
    val top = rows.scroll - rows.scrolled - content.translationY
    val height = (content.parent as? ScrollView)?.height ?: content.height
    var first = Int.MAX_VALUE
    var jump = 0
    for (view in rows.views) {
      val row = rows[view]
      val move = row.move ?: continue
      val before = row.top + move
      if (before >= first || before + row.previousHeight <= top || before >= top + height) continue
      if (abs(move) >= height) continue
      first = before
      jump = move
    }
    return jump
  }

  private companion object {
    // About 44 px/frame at 60 Hz on a 420 dpi phone. A line stays below the cap.
    const val TOP_SPEED_DP = 1000f
    const val SPEED_UP_DP = 6000f
    const val LONGEST_FRAME_MS = 34L
    const val REST_PX = 0.5f
  }
}

/**
 * Keeps the last row of a list shorter than the screen at the same distance from the composer while
 * the keyboard opens or closes. The list itself takes its new padding in one step, and JavaScript
 * fills or empties the space above the rows some frames later.
 */
internal class KeyboardFollow(private val list: () -> ScrollView?) :
  WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
  var follows = false
    private set

  /** Whether the keyboard is opening or closing over any list. */
  var running = false
    private set

  /** The list's bottom padding while the keyboard is down, and before this move. */
  private var closedPadding = -1
  private var height = 0
  private var shown = 0f

  override fun onPrepare(animation: WindowInsetsAnimationCompat) {
    if (animation.typeMask and IME == 0) return
    running = true
    follows = false
    val list = list() ?: return
    val content = list.getChildAt(0) ?: return
    if (shown == 0f) closedPadding = list.paddingBottom
    val fits = closedPadding >= 0 && content.height <= list.height - closedPadding + ROUNDING_PX
    if (!fits || abs(list.fromEnd() ?: return) > ROUNDING_PX) return
    follows = true
  }

  override fun onStart(
    animation: WindowInsetsAnimationCompat,
    bounds: WindowInsetsAnimationCompat.BoundsCompat
  ): WindowInsetsAnimationCompat.BoundsCompat {
    if (animation.typeMask and IME != 0) height = bounds.upperBound.bottom
    return bounds
  }

  override fun onProgress(
    insets: WindowInsetsCompat,
    running: List<WindowInsetsAnimationCompat>
  ): WindowInsetsCompat {
    if (height > 0 && running.any { it.typeMask and IME != 0 }) {
      shown = (insets.getInsets(IME).bottom.toFloat() / height).coerceIn(0f, 1f)
    }
    return insets
  }

  override fun onEnd(animation: WindowInsetsAnimationCompat) {
    if (animation.typeMask and IME == 0) return
    running = false
    shown = if (shown < 0.5f) 0f else 1f
    follows = false
  }

  /** Returns whether it placed the rows. Once [follows] is over they are free to settle. */
  fun step(list: ScrollView, content: View): Boolean {
    if (!follows) return false
    val padding = closedPadding + shown * (maxOf(list.paddingBottom, closedPadding) - closedPadding)
    val gap = list.height - padding - content.height + list.scrollY
    content.translationY = if (abs(gap) > ROUNDING_PX) gap else 0f
    return true
  }

  private companion object {
    val IME = WindowInsetsCompat.Type.ime()
    const val ROUNDING_PX = 2
  }
}
