package expo.modules.t3composereditor

import android.view.View
import android.view.ViewGroup
import android.widget.ScrollView
import kotlin.math.abs
import kotlin.math.exp

/** How long [settle] takes to come to rest. */
internal const val SETTLE_MS = 480L
internal const val SPRING = 17f

/** A critically damped spring: it leaves gently, never overshoots, and eases into place. */
internal fun settle(elapsed: Long): Float {
  if (elapsed >= SETTLE_MS) return 1f
  val phase = SPRING * elapsed / 1000f
  return 1f - (1f + phase) * exp(-phase)
}

/**
 * The transcript makes room for a sent message by scrolling to its new end in one frame. This holds
 * the rows where they were and lets them go on a spring.
 */
internal class ListEase private constructor(
  private val content: View,
  private val rows: List<View>,
  private val root: View
) {
  private val density = root.resources.displayMetrics.density
  private val tops = FloatArray(rows.size) { rows[it].positionIn(root)[1] }
  private val jumps = FloatArray(rows.size)
  private var held = 0f
  private var heldAt = 0L

  /** While the list is [carried] its own moves are smooth already, and only an old glide runs on. */
  fun step(now: Long, carried: Boolean) {
    val left = held * (1f - settle(now - heldAt))
    for ((index, row) in rows.withIndex()) {
      if (!row.isAttachedToWindow) {
        jumps[index] = 0f
        continue
      }
      val top = row.positionIn(root)[1] - content.translationY
      jumps[index] = tops[index] - top
      tops[index] = top
    }
    val jump = sharedJump()
    if (!carried && abs(jump) > JUMP_DP * density) {
      // A longer jump means the list went somewhere else, or gave the row to another message.
      held = if (abs(jump) < root.height * LONGEST_JUMP) left + jump else 0f
      heldAt = now
      content.translationY = held
    } else {
      content.translationY = left
    }
  }

  /** The list reuses its rows, so one row can move alone. Only a move that two make is the list's. */
  private fun sharedJump(): Float {
    if (jumps.size == 1) return jumps[0]
    for (first in jumps.indices) {
      for (second in first + 1 until jumps.size) {
        if (abs(jumps[first] - jumps[second]) < 1f) return jumps[first]
      }
    }
    return 0f
  }

  fun settled(now: Long) = now - heldAt >= SETTLE_MS

  fun release() {
    content.translationY = 0f
  }

  companion object {
    private const val JUMP_DP = 24f
    private const val LONGEST_JUMP = 0.6f
    private const val TRACKED_ROWS = 3

    /** Eases the list that holds [bubble], by the lowest rows on screen that are not its own. */
    fun around(bubble: View, root: View): ListEase? {
      var child = bubble
      var parent = bubble.parent as? View
      while (parent != null && parent !is ScrollView) {
        child = parent
        parent = parent.parent as? View
      }
      val content = (parent as? ScrollView)?.getChildAt(0) as? ViewGroup
      return if (child === content) of(content, bubble, root) else null
    }

    private fun of(content: ViewGroup, bubble: View, root: View): ListEase? {
      // Something else is already easing it.
      if (content.translationY != 0f) return null
      val rows = mutableListOf<Pair<View, Float>>()
      collectRows(content, bubble, root, rows)
      if (rows.isEmpty()) return null
      rows.sortByDescending { it.second }
      return ListEase(content, rows.take(TRACKED_ROWS).map { it.first }, root)
    }

    fun firstScrollView(parent: ViewGroup): ScrollView? {
      for (index in 0 until parent.childCount) {
        val child = parent.getChildAt(index)
        if (child is ScrollView) return child
        if (child is ViewGroup) firstScrollView(child)?.let { return it }
      }
      return null
    }

    /** Rows sit in one or two wrappers that run past the screen, so look inside anything that tall. */
    private fun collectRows(
      view: View,
      bubble: View,
      root: View,
      into: MutableList<Pair<View, Float>>
    ) {
      if (view.height == 0) return
      val bottom = view.positionIn(root)[1] + view.height
      val own = holds(view, bubble)
      if (view is ViewGroup && view.childCount > 0 && (own || bottom >= root.height)) {
        for (index in 0 until view.childCount) {
          collectRows(view.getChildAt(index), bubble, root, into)
        }
      } else if (!own && bottom > 0f && bottom < root.height) {
        into += view to bottom
      }
    }

    private fun holds(view: View, bubble: View): Boolean {
      var parent = bubble.parent
      while (parent is View) {
        if (parent === view) return true
        parent = parent.parent
      }
      return view === bubble
    }
  }
}

/** This view's top left corner inside [ancestor], including scrolling and transforms. */
internal fun View.positionIn(ancestor: View): FloatArray {
  val own = IntArray(2)
  val outer = IntArray(2)
  getLocationInWindow(own)
  ancestor.getLocationInWindow(outer)
  return floatArrayOf((own[0] - outer[0]).toFloat(), (own[1] - outer[1]).toFloat())
}
