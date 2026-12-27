package expo.modules.t3composereditor

import android.graphics.Rect
import android.view.View
import android.view.ViewGroup
import kotlin.math.abs

private fun View.hasVisibleContent(skipFooter: Boolean = false): Boolean {
  if (alpha <= 0f || visibility != View.VISIBLE) return false
  if (skipFooter && getTag(com.facebook.react.R.id.view_tag_native_id) == "thread-agents-footer") return false
  if (this !is ViewGroup) return true
  for (index in 0 until childCount) {
    if (getChildAt(index).hasVisibleContent(skipFooter)) return true
  }
  return false
}

/** One message, step or line of the transcript. The list mounts a new view for each. */
internal class Row {
  /** Its place in the content, not on screen. */
  var top = 0
  var height = 0
  var previousHeight = 0

  /** How far it went up in the content since the frame before, or null when it was not there. */
  var move: Int? = null
  var frame = 0

  /** Where it still is, compared to its place, and since when. */
  var held = 0f
  var since = 0L
}

/** The mounted rows of the transcript, from top to bottom, as they stand in this frame. */
internal class Rows {
  private val byView = HashMap<View, Row>()
  val views = ArrayList<View>()
  private var frame = 0
  var scroll = 0
    private set
  var scrolled = 0
    private set
  private var bottom = 0
  var growth = 0
    private set

  operator fun get(view: View): Row = byView.getValue(view)

  operator fun contains(view: View) = view in byView

  fun note(content: ViewGroup, scrollY: Int) {
    frame++
    // Opening a thread at its end establishes the origin, not a fling.
    scrolled = if (frame == 1) 0 else scrollY - scroll
    scroll = scrollY
    growth = if (frame == 1) 0 else content.bottom - bottom
    bottom = content.bottom
    views.clear()
    val area = areaOf(content)
    val containers = area?.getChildAt(0) as? ViewGroup
    if (containers != null) {
      for (index in 0 until containers.childCount) {
        val view = containers.getChildAt(index)
        if (view.height == 0) continue
        val top = area.top + containers.top + view.top
        val row = byView.getOrPut(view) { Row() }
        row.move = if (row.frame == frame - 1 && row.frame != 0) row.top - top else null
        row.top = top
        row.previousHeight = row.height
        row.height = view.height
        row.frame = frame
        views += view
      }
    }
    val each = byView.iterator()
    while (each.hasNext()) {
      val (view, row) = each.next()
      if (row.frame == frame) continue
      // The next step can take a waiting row's place while a line above is
      // still opening. Its new view must start at the old view's drawn Y.
      if (row.held != 0f) {
        val next = views.firstOrNull {
          val candidate = this[it]
          candidate.move == null && candidate.top == row.top && candidate.held == 0f
        }
        if (next != null) {
          this[next].held = row.held
          this[next].since = row.since
        }
      }
      place(view, 0f)
      each.remove()
    }
    views.sortBy { this[it].top }
  }

  private val bounds = Rect()

  // A snapshot can replace every key before Fabric mounts the new end.
  // Preserve the offset used for virtualization. Clamp only the drawn
  // position. Keep a whole short row clear of the edge fade. A tall row
  // needs to cover only half the viewport. The Agents link can
  // move independently of the last reply and cannot stand in for it.
  fun keepVisible(content: View, viewport: Int) {
    if (viewport <= 0) return
    val y = scroll - content.translationY
    var nearest = Float.POSITIVE_INFINITY
    for (index in views.lastIndex downTo 0) {
      val view = views[index]
      val height = if (view.getClipBounds(bounds)) minOf(bounds.bottom, view.height) else view.height
      if (height <= 0) continue
      val top = this[view].top + view.translationY - y
      val overlap = minOf(height.toFloat(), viewport / 2f)
      val shift = when {
        top + height < overlap -> overlap - top - height
        top > viewport - overlap -> viewport - top - overlap
        else -> 0f
      }
      if (abs(shift) >= abs(nearest) || !view.hasVisibleContent(skipFooter = true)) continue
      if (shift == 0f) return
      nearest = shift
    }
    if (nearest.isFinite()) content.translationY += nearest
  }

  // A measuring slot can have a height but still be transparent. Find
  // the painted interval nearest the viewport, skipping gaps between
  // independently mounted groups. Keep both ends of the list reachable.
  fun paintOffset(y: Int, viewport: Int, height: Int): Float {
    if (viewport <= 0 || height <= viewport) return 0f
    val bottom = y + viewport
    val middle = y + viewport / 2
    var before = 0
    var after = height
    // Check the neighbors around the middle. A retained distant row
    // cannot hide a gap in this window.
    var index = views.indexOfFirst { this[it].top > middle }
    if (index < 0) index = views.size
    for (i in index - 1 downTo 0) {
      val view = views[i]
      val row = this[view]
      val end = row.top + row.height
      if (end <= 0 || !view.hasVisibleContent()) continue
      if (row.top > y && row.top > viewport / 2) {
        val previous = views.getOrNull(i - 1)
        if (previous == null || this[previous].top + previous.height < y - viewport / 2) {
          return (y - row.top).toFloat()
        }
      }
      if (end >= bottom) return 0f
      before = end
      break
    }
    for (i in index until views.size) {
      val view = views[i]
      if (!view.hasVisibleContent()) continue
      after = this[view].top
      break
    }
    if (before == 0 && after == height) return 0f
    if (before == 0) return minOf(0, y - after).toFloat()
    if (after - before < viewport / 2) return 0f
    if (after == height) return maxOf(0, bottom - before).toFloat()
    return if (middle - before <= after - middle) maxOf(0, bottom - before).toFloat()
      else minOf(0, y - after).toFloat()
  }

  /** A scroll that only replaced an equal offset of the content. No row moved on screen. */
  fun exchanged(distance: Int) {
    scroll += distance
  }

  /** The rows share one parent, next to a header, a spacer and a footer. */
  private fun areaOf(content: ViewGroup): ViewGroup? {
    var area: ViewGroup? = null
    for (index in 0 until content.childCount) {
      val child = content.getChildAt(index) as? ViewGroup ?: continue
      if (child.childCount > 0 && child.height > (area?.height ?: 0)) area = child
    }
    return area
  }

  fun rest() {
    frame = 0
    for (view in byView.keys) place(view, 0f)
    byView.clear()
    views.clear()
  }
}

private fun place(view: View, offset: Float) {
  view.translationY = offset
  if (offset == 0f) view.clipBounds = null
}

/**
 * Turns the jumps of the transcript into glides, each row on its own spring. A card over the
 * composer moves every row. A step that opens or closes moves the rows on one side of it, and they
 * uncover what it shows as they make way.
 */
internal class RowEase(private val rows: Rows) {
  private var moving = false

  /** How far the list scrolled in the frame before. A fling is not a jump. */
  private var gliding = 0
  private val clip = Rect()

  /** The rows from top to bottom as they were when they began to move, with the new ones between. */
  private val order = ArrayList<View>()

  /** A fold owns the whole movement. During a live follow, SpaceEase already
   * carries the anchor, so only the layout change relative to it belongs here.
   */
  fun step(height: Int, density: Float, now: Long, watching: Boolean, anchor: Int? = null): Boolean {
    val jumped = if (anchor == null) watching && lift(height, density, now)
      else reflow(height, density, now, anchor)
    gliding = if (jumped) 0 else rows.scrolled
    if (!moving && !jumped) {
      order.clear()
      order.addAll(rows.views)
      // A reply can grow a line some frames before the list makes room for it.
      cover()
      return false
    }
    if (anchor == null) keepOrder() else {
      order.clear()
      order.addAll(rows.views)
    }
    moving = false
    for (view in rows.views) {
      val row = rows[view]
      val left = left(row, now)
      if (left != 0f) moving = true else row.held = 0f
      place(view, left)
    }
    if (moving) cover()
    return moving
  }

  private fun left(row: Row, now: Long) =
    if (row.held == 0f || now <= row.since) row.held else row.held * (1f - settle(now - row.since))

  // A paragraph can gain a line after the tool below it has already mounted.
  // Hold only those neighbours that were visible before and are still nearby.
  private fun reflow(height: Int, density: Float, now: Long, anchor: Int): Boolean {
    var jumped = false
    for (view in rows.views) {
      val row = rows[view]
      val move = row.move ?: continue
      val jump = move - anchor
      if (abs(jump) <= ROW_JUMP_DP * density || abs(jump) > height * LONGEST_JUMP) continue
      val before = row.top + move - rows.scroll + rows.scrolled
      if (before + row.previousHeight < 0 || before >= height) continue
      // An invisible slot has no old position to preserve. Let it take the new
      // height now, so it neither clips the new line nor passes a phantom
      // offset to the first visible step that replaces it.
      row.held = if (view.hasVisibleContent()) left(row, now) + jump else 0f
      row.since = now
      jumped = true
    }
    if (jumped) lead()
    return jumped
  }

  /** Holds every row that jumped where it was. Returns whether one did. */
  private fun lift(height: Int, density: Float, now: Long): Boolean {
    var first: Int? = null
    var together = true
    for (view in rows.views) {
      val move = rows[view].move ?: continue
      if (first == null) first = move else if (abs(first - move) > 1) together = false
    }
    val shared = (first ?: return false) + rows.scrolled - gliding
    // All rows went far: the list shows another part of the transcript.
    if (together && abs(shared) > height * LONGEST_JUMP) return false
    val held = rows.views.any { rows[it].since > now }
    val least = density * if (together && !held) LIST_JUMP_DP else ROW_JUMP_DP
    var jumped = false
    for (view in rows.views) {
      val row = rows[view]
      val jump = (row.move ?: continue) + rows.scrolled - gliding
      if (abs(jump) <= least) continue
      row.held = left(row, now) + jump
      row.since = if (together) maxOf(now, row.since) else now + HOLD_MS
      jumped = true
    }
    if (jumped) lead()
    return jumped
  }

  /** A new row comes in with the one above it, or the one below when it is the first. */
  private fun lead() {
    val views = rows.views
    for (index in views.indices) {
      val row = rows[views[index]]
      if (row.move != null || row.held != 0f) continue
      val guide =
        (index - 1 downTo 0).firstNotNullOfOrNull { known(views[it]) }
          ?: (index + 1 until views.size).firstNotNullOfOrNull { known(views[it]) }
          ?: return
      row.held = guide.held
      row.since = guide.since
    }
  }

  private fun known(view: View) = rows[view].takeIf { it.move != null }

  /** Steps that fade out keep their place, so the reply that closes over them must stay below them. */
  private fun keepOrder() {
    order.retainAll { it in rows }
    for ((index, view) in rows.views.withIndex()) {
      if (view in order) continue
      order.add(if (index == 0) 0 else order.indexOf(rows.views[index - 1]) + 1, view)
    }
  }

  /** Cuts a row off where the next one is, for as long as the space between them changes. */
  private fun cover() {
    var limit = Float.MAX_VALUE
    var below: View? = null
    for (view in order.asReversed()) {
      val row = rows[view]
      val top = row.top + view.translationY
      val opens = below != null && abs(below.translationY - view.translationY) >= 0.5f
      if (opens || limit < top + row.height - 1f) {
        clip.set(-OUTSIDE_PX, -OUTSIDE_PX, view.width + OUTSIDE_PX, (limit - top).toInt())
        if (clip.bottom < clip.top) clip.bottom = clip.top
        view.clipBounds = clip
      } else {
        view.clipBounds = null
      }
      limit = minOf(limit, top)
      below = view
    }
  }

  private companion object {
    /** While it follows a reply the list scrolls this much in a frame. */
    const val LIST_JUMP_DP = 24f
    const val ROW_JUMP_DP = 2f
    const val LONGEST_JUMP = 0.6f

    /**
     * The list first gives the rows their new place, and sometimes scrolls to match two frames
     * later. The rows wait for that, so that none sets off in the wrong direction.
     */
    const val HOLD_MS = 32L

    /** Leaves what a row draws past its other edges alone. */
    const val OUTSIDE_PX = 10_000
  }
}
