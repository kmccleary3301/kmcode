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
  private var previousReserve = 0
  /** How far the rows are from their place, and how fast that changes each second. */
  private var offset = 0f

  /** New rows are still coming up from below the end. */
  val rising get() = offset > 0f

  private var speed = 0f
  private var steppedAt = 0L
  /** Resting rows take back lost space from here on. */
  private var settlesAt = 0L

  fun reset(content: View? = null) {
    content?.translationY = 0f
    offset = 0f
    previousReserve = 0
  }

  /** A drag starts at the pixels the reader sees, even halfway through a follow. */
  fun takeOver(list: ScrollView) {
    if (offset == 0f) return
    val content = list.getChildAt(0) ?: return
    val before = list.scrollY
    list.scrollBy(0, -offset.roundToInt())
    rows.exchanged(list.scrollY - before)
    reset(content)
  }

  /** Keeps the rows where they are although their place went up by [distance]. */
  fun hold(distance: Float) {
    if (distance == 0f) return
    val before = offset
    offset += distance
    // At rest, or sent back to the other side while it still moved. The speed
    // it had would carry the page further away first.
    if (before * offset <= 0f) {
      speed = 0f
      steppedAt = AnimationUtils.currentAnimationTimeMillis()
      // The row that needs this space is often one commit behind the one that
      // left it. Going down for it and up again would nudge the whole page.
      settlesAt = if (offset < 0f) steppedAt + SHRINK_WAIT_MS else 0L
    }
  }

  /** The screen still shows the frame before, so this motion waits with it. */
  fun stall(time: Long) {
    steppedAt += time
  }

  /** Ease both sides of a measured height change. A scroll correction by
   * itself can consume a pending glide but cannot start a reverse one. */
  fun step(
    content: ViewGroup,
    density: Float,
    anchor: Int = visibleJump(content),
    edgeShift: Float? = null,
    strip: Int = 0,
    reserve: Int = 0
  ): Boolean {
    // At the moving composer, measure from the content end. Keyboard
    // padding changes scrollY but only the incoming reply changes that distance.
    val correction = reserve - previousReserve
    previousReserve = reserve
    // What a row that opens by its own height has scrolled is a motion already.
    val growth = rows.growth - rows.made
    val scrolled = rows.scrolled - minOf(rows.made, maxOf(0, rows.scrolled))
    val movement = anchor + (if (edgeShift == null) scrolled else growth) - correction + strip
    // The footer and the first reply can commit in different frames. If
    // space really disappeared, hold its pixels just as we do for growth.
    // Only the measured shrink can pull the content below its previous end.
    val jump = maxOf(movement, minOf(0, growth - correction + strip))
    if (movement < jump) offset = maxOf(0f, offset + movement - jump)
    // Only glide overlapping pages. Rows.pageReady owns the exchange
    // when a change leaves no common screen space. The list can reserve more
    // than a page for a new reply until it is measured, one commit later.
    val list = content.parent as? ScrollView
    if (list != null && !rows.reservesRoom() &&
        abs(offset + jump) >= list.height - list.paddingBottom - list.paddingTop) {
      reset()
      content.translationY = edgeShift ?: 0f
      return false
    }
    if (offset != 0f) glide(density)
    if (abs(jump) > 1) hold(jump.toFloat())
    // A fling or the IME can leave a translation even when this spring was idle.
    content.translationY = offset + reserve + (edgeShift ?: 0f)
    return offset != 0f
  }

  private fun glide(density: Float) {
    val now = AnimationUtils.currentAnimationTimeMillis()
    val seconds = minOf(now - steppedAt, LONGEST_FRAME_MS) / 1000f
    steppedAt = now
    if (offset < 0f && now < settlesAt) return
    settlesAt = 0L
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
    const val SHRINK_WAIT_MS = 200L
    const val REST_PX = 0.5f
  }
}

/** The slot below a promoted prompt belongs to the reply until its
 * measured body and actions replace the wait and the list footer. */
internal class PromotedRow(val id: String, private var reserved: Int) {
  fun correction(actual: Int, measured: Int): Int {
    reserved = maxOf(reserved, measured)
    return actual - reserved
  }
}

internal const val AT_END_PX = 2

/** A rounded inset can differ from the measured marker by a pixel. The
 * flight and the resting list must agree on which edge owns that pixel.
 * During keyboard motion the marker still owns every step. */
internal fun View?.endCorrection(list: ScrollView, content: View, moving: Boolean = false): Float {
  if (this?.isAttachedToWindow != true) return 0f
  val shift = positionIn(list)[1] - (content.bottom - list.scrollY)
  return if (!moving && abs(shift) <= AT_END_PX) 0f else shift
}

internal class KeyboardFollow :
  WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
  private var current: WindowInsetsAnimationCompat? = null
  val running get() = current != null

  override fun onPrepare(animation: WindowInsetsAnimationCompat) {
    if (animation.typeMask and WindowInsetsCompat.Type.ime() != 0) current = animation
  }

  override fun onProgress(
    insets: WindowInsetsCompat,
    running: List<WindowInsetsAnimationCompat>
  ) = insets

  override fun onEnd(animation: WindowInsetsAnimationCompat) {
    if (current === animation) current = null
  }
}
