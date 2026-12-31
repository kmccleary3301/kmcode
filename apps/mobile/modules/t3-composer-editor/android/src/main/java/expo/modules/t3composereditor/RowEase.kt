package expo.modules.t3composereditor

import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.view.SurfaceView
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.ImageView
import android.widget.TextView
import kotlin.math.abs
import kotlin.math.roundToInt

private fun View.hasVisibleContent(): Boolean {
  if (alpha <= 0f || visibility != View.VISIBLE) return false
  if (this !is ViewGroup) return true
  for (index in 0 until childCount) {
    if (getChildAt(index).hasVisibleContent()) return true
  }
  return false
}

// A measured Markdown container may still have no rendered segments. Only
// inspect leaves in the clip, including the inner scroll of a table or code block.
private const val EMPTY = 0
private const val INK = 1
private const val PENDING = 2
private const val FEEDBACK = 4
private const val BLOCK_GAP_DP = 40

private fun View.paintIn(start: Int, end: Int): Int {
  if (start >= end || height <= start || end <= 0 || width <= 0 || visibility != View.VISIBLE || alpha <= 0f) return EMPTY
  // Pictures can fill the whole page with the sent message, and the send paints it over the list.
  // The page before, held for it, would have the message in it a second time.
  if (this is T3MessageBubbleView && carried) return INK
  if (Build.VERSION.SDK_INT >= 29 && transitionAlpha <= 0f) return EMPTY
  val kind = getTag(com.facebook.react.R.id.view_tag_native_id)
  // The opaque cover and its label are siblings of the WebView. Do not
  // credit the renderer underneath it with any ink until the cover goes.
  if (kind == "thread-page-pending" && this is ViewGroup) {
    val cover = getChildAt(childCount - 1) as? ViewGroup ?: return PENDING
    val label = cover.getChildAt(cover.childCount - 1) ?: return PENDING
    if (label.height == 0 || cover.height == 0) return PENDING
    val center = (maxOf(0, start) + minOf(height, end)) / 2f
    label.translationY = center - label.height / 2f - label.top
    return FEEDBACK
  }
  val markdown = kind == "thread-markdown"
  val paint = when (this) {
    is TextView -> {
      val lines = layout
      if (lines != null && text.isNotEmpty() && lines.height + totalPaddingTop > start &&
          totalPaddingTop < end && currentTextColor ushr 24 != 0) INK else EMPTY
    }
    is ImageView -> if (drawable != null) INK else EMPTY
    // These draw by themselves. One can fill the whole page.
    is WebView, is SurfaceView, is TextureView -> INK
    is T3MessageBubbleView -> if (retained != null) INK else childPaint(start, end)
    is ViewGroup -> childPaint(start, end)
    else -> EMPTY
  }
  return if (markdown && paint == EMPTY && !isGap(minOf(end, height) - maxOf(start, 0))) PENDING else paint
}

/** The space below the last line, or between two blocks, is as empty as text yet to come. */
private fun View.isGap(shown: Int): Boolean {
  if (shown > BLOCK_GAP_DP * resources.displayMetrics.density) return false
  return if (this is ViewGroup) childPaint(0, height) and INK != 0 else this is TextView && text.isNotEmpty()
}

private fun ViewGroup.childPaint(start: Int, end: Int): Int {
  var result = EMPTY
  val from = maxOf(0, start) + scrollY
  val to = minOf(height, end) + scrollY
  for (i in 0 until childCount) {
    val child = getChildAt(i)
    val y = child.y.roundToInt()
    if (y >= to || y + child.height <= from) continue
    result = result or child.paintIn(from - y, to - y)
    if (result and PENDING != 0) break
  }
  return result
}

/** One message, step or line of the transcript. The list mounts a new view for each. */
internal class Row {
  /** Its place in the content, not on screen. */
  var top = 0
  var height = 0
  var previousHeight = 0
  var paintedTop = 0
  var paintedHeight = 0
  var paintedChild = View.NO_ID

  /** How far it went up in the content since the frame before, or null when it was not on screen. */
  var move: Int? = null
  /** Mounted under a held page. Where the list first guessed it to be was never drawn. */
  var unseen = false
  var frame = 0
  var pendingPair = false
  var page = false

  /** Came in behind a row that still has to make way, and shows as its first line comes clear. */
  var veiled = false

  /** Where it still is, compared to its place, and since when. */
  var held = 0f
  var since = 0L
  var pace = 1f

  /** How far the row above has grown past the place the list still gives this one. */
  var lag = 0

  // Yoga rounds the two edges separately. Moving a report can change its
  // height by a pixel without replacing it with a retry message.
  fun pageCollapsed(before: Int, after: Int) = page && after > 0 && before - after > AT_END_PX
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
  /** The screen still shows an earlier page, not these rows. */
  var waiting = false
  private var bottom = 0
  var growth = 0
    private set

  /** A row that opens by a height of its own, which is a motion already and no jump to ease. */
  var unfolding: View? = null
    private set
  /** How far it opened that the list made room for in this frame, and how far it still has to. */
  var made = 0
    private set
  var late = 0
    private set
  private var still = 0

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
        val first = row.frame == 0
        row.unseen = first || (row.unseen && waiting)
        if (row.unseen && !first) row.held = 0f
        row.move = if (row.frame == frame - 1 && !row.unseen) row.top - top else null
        if (row.frame == 0 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          val kind = view.rowKind()
          row.pendingPair = kind == "thread-reply-pair"
          row.page = kind == "thread-html"
        }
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
          this[next].pace = row.pace
        }
      }
      if (row.pendingPair || row.veiled) view.transitionAlpha = 1f
      place(view, 0f)
      each.remove()
    }
    views.sortBy { this[it].top }
    unfold()
  }

  private fun unfold() {
    made = 0
    val view = unfolding?.takeIf { it in this } ?: views.firstOrNull {
      val row = this[it]
      row.move != null && row.height > row.previousHeight && it.unfolds()
    }
    if (view !== unfolding) {
      unfolding = view
      late = 0
      still = 0
    }
    val row = this[view ?: return]
    val grown = if (row.move == null) 0 else row.height - row.previousHeight
    late += grown
    made = growth.coerceIn(minOf(0, late), maxOf(0, late))
    late -= made
    still = if (grown == 0 && made == 0) still + 1 else 0
    if (still < LATE_FRAMES) return
    unfolding = null
    late = 0
  }

  /** A page that ends above [inset] is out of sight, and the list keeps the reader's place itself. */
  fun shrinkingPage(inset: Int = 0) = views.firstOrNull {
    val row = this[it]
    row.top + row.height > scroll + inset && row.pageCollapsed(row.height, it.height) && it.isAttachedToWindow
  }

  private val bounds = Rect()

  // Keep the last complete page until laid-out cells cover the visible
  // part of the row layer and real conversation ink is ready in that clip.
  // Headers, insets, the end spacer and the footer are outside this span.
  fun pageReady(content: ViewGroup, viewport: Int, inset: Int = 0): Boolean {
    val layer = views.firstOrNull()?.parent as? ViewGroup ?: return false
    val area = layer.parent as? ViewGroup ?: return false
    if (layer.alpha <= 0f || area.alpha <= 0f || content.alpha <= 0f) return false
    val offset = content.translationY.roundToInt() - scroll
    // A glide can hide an empty estimate just below the clip. A row growing
    // past that edge already fills it: don't hold the picture as it opens.
    if (waiting && content.translationY > 0 && area.top + layer.bottom - scroll <= viewport &&
        layer.height - views.last().bottom > AT_END_PX) return false
    val start = maxOf(0, area.top + layer.top + offset)
    val end = minOf(viewport, area.top + layer.bottom + offset + this[views.last()].lag)
    if (start >= end) return false
    var through = start
    var message = false
    var feedback = false
    for (view in views) {
      val row = this[view]
      val top = row.top + view.translationY.roundToInt() + offset
      val clipped = view.getClipBounds(bounds)
      val first = top + if (clipped) maxOf(0, bounds.top) else 0
      val last = top + if (clipped) minOf(row.height, bounds.bottom) else row.height
      // A missing cell is a hole in the layout. Rows that still cross the
      // space another left, and clip each other there, are not. A picture
      // held for those would swallow their motion and end in a jump.
      val from = row.top + row.lag + offset
      val to = from + row.height
      if (to > start && from < end && to > from) {
        if (from > through + AT_END_PX) return false
        through = maxOf(through, to)
      }
      if (last <= start || first >= end || last <= first) continue
      when (view.rowKind()) {
        "thread-wait", "thread-status", "thread-agents-footer" -> continue
      }
      val paint = view.paintIn(maxOf(start, first, inset) - top, minOf(end, last) - top)
      if (paint and PENDING != 0) return false
      if (paint and INK != 0) message = true
      if (paint and FEEDBACK != 0) feedback = true
    }
    return (message || feedback) && through >= end - AT_END_PX
  }

  // A fold can have continuous final layout while the presented rows
  // are still far apart. Only fill between their actual clipped edges.
  fun exposed(content: ViewGroup, start: Int, end: Int, gap: Rect) {
    var through = start
    val offset = content.translationY.roundToInt() - scroll
    gap.setEmpty()
    val layer = views.firstOrNull()?.parent as? ViewGroup
    if (layer == null || layer.alpha <= 0f || (layer.parent as? View)?.alpha == 0f || content.alpha <= 0f) {
      gap.set(0, start, content.width, end)
      return
    }
    fun extend(to: Int) {
      if (to - through > maxOf(AT_END_PX, gap.height())) gap.set(0, through, content.width, to)
    }
    for (view in views) {
      val row = this[view]
      val top = row.top + view.translationY.roundToInt() + offset
      val clipped = view.getClipBounds(bounds)
      val first = maxOf(start, top + if (clipped) maxOf(0, bounds.top) else 0)
      val last = minOf(end, top + if (clipped) minOf(row.height, bounds.bottom) else row.height)
      if (last <= first || last <= through) continue
      if (view.paintIn(first - top, last - top) and (INK or FEEDBACK) == 0) continue
      extend(first)
      through = last
    }
    extend(end)
  }

  /** The list keeps room for a row it has not measured yet, at its end or above the row that ends it. */
  fun reservesRoom(): Boolean {
    var end = (views.lastOrNull()?.parent as? ViewGroup ?: return false).height
    for (view in views.asReversed()) {
      if (end - view.bottom > AT_END_PX) return true
      if (this[view].top <= scroll - scrolled) return false
      end = view.top
    }
    return false
  }

  /** How far down the first row the reader saw a frame ago has moved on screen since. */
  fun slip(viewport: Int): Int {
    val from = scroll - scrolled
    val row = views.map { this[it] }.filter { row ->
      val top = row.top + (row.move ?: return@filter false)
      top + row.previousHeight > from && top < from + viewport
    }.minByOrNull { it.top + checkNotNull(it.move) } ?: return 0
    return -checkNotNull(row.move) - scrolled
  }

  // LegendList can extend the layer one commit before it moves the cells.
  fun endIsMeasured(): Boolean {
    val last = views.lastOrNull() ?: return false
    val layer = last.parent as? ViewGroup ?: return false
    return abs(layer.height - last.bottom) <= AT_END_PX
  }

  // The list gets the new data before it replaces the keyed child in the last cell.
  private var paintedEnd = View.NO_ID
  private fun View.childId() = (this as? ViewGroup)?.getChildAt(0)?.id ?: id

  fun replacedEnd() = endIsMeasured() && (paintedEnd == View.NO_ID || views.last().childId() != paintedEnd)

  fun notePage(content: View, shared: Path?) {
    paintedEnd = views.lastOrNull()?.childId() ?: View.NO_ID
    val offset = content.translationY.roundToInt() - scroll
    for (view in views) {
      val row = this[view]
      val top = row.top + view.translationY.roundToInt() + offset
      val child = view.childId()
      if (shared != null && child != View.NO_ID && child == row.paintedChild &&
          top == row.paintedTop && view.height == row.paintedHeight) {
        shared.addRect(0f, top.toFloat(), content.width.toFloat(), (top + view.height).toFloat(), Path.Direction.CW)
      }
      row.paintedTop = top
      row.paintedHeight = view.height
      row.paintedChild = child
    }
  }

  // Position from the footer back, independent of the estimates for unseen
  // history. Do not feed these paint offsets back into the virtualizer.
  fun placeOpening(content: ViewGroup, end: Int, offset: Int): Boolean {
    val layer = views.lastOrNull()?.parent as? ViewGroup ?: return false
    val area = layer.parent as? ViewGroup ?: return false
    layer.alpha = 1f
    val layerEnd = area.top + layer.bottom
    var next = layerEnd
    var shift = end - (content.height - scroll)
    for (index in views.lastIndex downTo 0) {
      val view = views[index]
      next -= view.height
      // Yoga rounds both ends of a row. Use its own top once the seam is closed.
      if (abs(next - this[view].top) <= 1) next = this[view].top
      place(view, (next - this[view].top).toFloat())
      if (view.rowKind() == "thread-open-target") {
        val top = if (offset >= 0) offset else ((end - view.height) * 0.2f).roundToInt()
        val atStart = this[views.first()].top == area.top + layer.top
        val limit = if (atStart) area.top + layer.top + views.take(index).sumOf { it.height } else top
        shift = maxOf(shift, minOf(top, limit) - (next - scroll))
      }
    }
    content.translationY = shift.toFloat()
    return true
  }

  // LegendList can update its extent before mounting a replacement cell.
  // Only count contiguous, laid out rows after the promoted card. A trailing
  // wait occupies the reserved space until the reply has its own actions.
  fun measuredAfter(cell: View): Int {
    val start = this[cell].top + cell.height
    var end = start
    for (index in views.indexOf(cell) + 1 until views.size) {
      val view = views[index]
      val top = this[view].top
      if (abs(top - end) > 2) break
      if (view.rowKind() == "thread-wait") break
      end = top + view.height
    }
    return end - start
  }

  private fun View.rowKind(): String? {
    var child: View? = this
    while (child != null) {
      val tag = child.getTag(com.facebook.react.R.id.view_tag_native_id)
      if (tag is String && tag.startsWith("thread-")) return tag
      child = (child as? ViewGroup)?.getChildAt(0)
    }
    return null
  }

  // Consecutive replies can arrive in one commit but enter the clip
  // separately as the list follows. Reveal both at their first shared paint.
  fun revealReplies(content: View, viewport: Int, following: Boolean) {
    var index = 0
    while (index < views.size) {
      val first = views[index++]
      if (!this[first].pendingPair) continue
      val second = views.getOrNull(index)?.takeIf { this[it].pendingPair }
      if (second != null) index++
      // Fabric can mount the last cell before the previous wait has
      // left. A lone cell in a moving window is not a complete pair.
      val still = content.translationY == 0f && first.translationY == 0f &&
        (second == null || second.translationY == 0f)
      val show = !following || still || (second != null &&
        (this[second].top - this[first].top + first.height > viewport ||
          this[second].top + second.translationY + content.translationY - scroll + first.height <= viewport))
      first.transitionAlpha = if (show) 1f else 0f
      this[first].pendingPair = !show
      if (second != null) {
        second.transitionAlpha = first.transitionAlpha
        this[second].pendingPair = !show
      }
    }
  }

  /** The screen still shows the frame before, so the motion of the rows waits with it. */
  fun stall(time: Long) {
    for (row in byView.values) if (row.held != 0f) row.since += time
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
    unfolding = null
    made = 0
    late = 0
    for ((view, row) in byView) {
      if (row.pendingPair || row.veiled) view.transitionAlpha = 1f
      place(view, 0f)
    }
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
   * With [resting] every row takes its place at once. The rows below [body] go
   * wherever its own animated height puts them.
   */
  fun step(height: Int, density: Float, now: Long, watching: Boolean, anchor: Int? = null,
           folding: Boolean = false, inset: Int = 0, resting: Boolean = false,
           pace: Float = 1f, body: View? = null): Boolean {
    val jumped = when {
      resting -> rest()
      body != null -> body in rows && stack(body, now)
      folding -> fold(now, inset, height, pace)
      anchor != null -> reflow(height, density, now, anchor)
      else -> watching && lift(height, density, now)
    }
    if (moving && !jumped && rows.waiting) lead()
    gliding = if (jumped) 0 else rows.scrolled
    if (body == null) for (view in rows.views) rows[view].lag = 0
    if (!moving && !jumped && body == null) {
      order.clear()
      order.addAll(rows.views)
      // A reply can grow a line some frames before the list makes room for it.
      cover(density)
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
      if (left != 0f) moving = true else {
        row.held = 0f
        row.pace = 1f
      }
      place(view, left + row.lag)
    }
    if (moving || body != null) cover(density)
    return moving
  }

  private fun left(row: Row, now: Long) =
    if (row.held == 0f || now <= row.since) row.held else
      row.held * (1f - settle(((now - row.since) * row.pace).toLong()))

  private fun rest(): Boolean {
    for (view in rows.views) {
      rows[view].held = 0f
      rows[view].pace = 1f
    }
    return false
  }

  // The list hears of a new height some frames after it is drawn. Easing each
  // of those late steps keeps the rows a whole fold behind the body.
  private fun stack(body: View, now: Long): Boolean {
    var next: Int? = null
    var changed = false
    for (view in rows.views) {
      val row = rows[view]
      val lag = next?.let { it - row.top } ?: 0
      val grown = if (next == null) 0 else rows[body].height - rows[body].previousHeight
      val other = (row.move ?: 0) + row.lag - lag + grown
      // Something else came or went in the same frame.
      if (row.move != null && abs(other) > 1) {
        row.held = left(row, now) + other
        row.since = now
        changed = true
      }
      row.lag = lag
      if (view === body) next = row.top + row.height else if (next != null) next += row.height
    }
    return changed
  }

  // Use each survivor's last drawn top. A close can change the height
  // before Android clamps scrollY, or retarget a still moving group.
  private fun fold(now: Long, inset: Int, end: Int, pace: Float): Boolean {
    var changed = false
    for (view in rows.views) {
      val row = rows[view]
      val delta = (row.move ?: continue) + rows.scrolled
      var start = view.translationY + delta
      if (row.pageCollapsed(row.previousHeight, row.height)) {
        // The retry replaces the visible label, not the offscreen top of a
        // long document. The rows on either side keep their own drawn tops.
        val top = row.top - rows.scroll
        val first = maxOf(inset.toFloat(), top + start)
        val last = minOf(end.toFloat(), top + start + row.previousHeight)
        if (last > first) start = (first + last - row.height) / 2f - top
      }
      if (abs(start - view.translationY) <= 1f) continue
      row.held = start
      row.since = now
      row.pace = pace
      changed = true
    }
    // Newly mounted detail rows must follow their heading. Otherwise
    // their final tops can clip the heading while it is still moving.
    if (changed || moving) lead()
    return changed
  }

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
      row.pace = 1f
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
      row.pace = 1f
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
      row.pace = guide.pace
      // Under a held page this runs again each frame. Only [cover] knows when the row is clear.
      if (Build.VERSION.SDK_INT >= 29 && row.held != 0f && !row.pendingPair) row.veiled = true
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
  private fun cover(density: Float) {
    var limit = Float.MAX_VALUE
    for (view in order.asReversed()) {
      val row = rows[view]
      val top = row.top + view.translationY
      if (limit < top + row.height - 1f) {
        clip.set(-OUTSIDE_PX, -OUTSIDE_PX, view.width + OUTSIDE_PX, (limit - top).toInt())
        if (clip.bottom < clip.top) clip.bottom = clip.top
        view.clipBounds = clip
      } else {
        view.clipBounds = null
      }
      if (row.veiled) {
        val lines = minOf(row.height.toFloat(), FIRST_LINES_DP * density)
        val clear = (((limit - top) / lines - 0.3f) / 0.7f).coerceIn(0f, 1f)
        row.veiled = clear < 1f
        // Never quite clear: a row without ink would hold the page before it on screen.
        view.transitionAlpha = maxOf(0.01f, clear * clear * (3f - 2f * clear))
      }
      // A fully clipped step cannot make room behind the reply covering it.
      limit = minOf(limit, top)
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

    /** An opening edge would slice through lines that are already bright. */
    const val FIRST_LINES_DP = 100f

    /** Leaves what a row draws past its other edges alone. */
    const val OUTSIDE_PX = 10_000
  }
}
