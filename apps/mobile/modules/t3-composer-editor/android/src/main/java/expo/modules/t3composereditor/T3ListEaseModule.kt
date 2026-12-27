package expo.modules.t3composereditor

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Build
import android.os.SystemClock
import android.view.MotionEvent
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.animation.AnimationUtils
import android.widget.ScrollView
import androidx.core.view.ViewCompat
import com.facebook.react.views.scroll.ReactScrollView
import com.facebook.react.views.scroll.ReactScrollViewHelper.HasFlingAnimator
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView
import kotlin.math.roundToInt

class T3ListEaseModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3ListEase")

    AsyncFunction("disclose") { tag: Int, key: String, opening: Boolean, top: Double, preceding: Int ->
      val row = appContext.findView<View>(tag) ?: return@AsyncFunction
      val feed = generateSequence<View>(row) { it.parent as? View }
        .filterIsInstance<T3ListEaseView>().firstOrNull() ?: return@AsyncFunction
      feed.disclose(row, key, opening, (top * row.resources.displayMetrics.density).roundToInt(),
        if (preceding < 0) null else appContext.findView<View>(preceding))
    }.runOnQueue(Queues.MAIN)

    View(T3ListEaseView::class) {
      Prop("openingInset") { view: T3ListEaseView, value: Double -> view.openingInset = value }
      Prop("openingOffset") { view: T3ListEaseView, value: Double -> view.openingOffset = value }
      Prop("feedEdge") { view: T3ListEaseView, tag: Int -> view.edgeTag = tag }
      Prop("cue") { view: T3ListEaseView, value: String? -> view.setCue(value) }
      Prop("reservingReply") { view: T3ListEaseView, value: Boolean -> view.reservingReply = value }
      Prop("pinned") { view: T3ListEaseView, value: Boolean -> view.pinned = value }
      Prop("following") { view: T3ListEaseView, value: Boolean -> view.following = value }
      AsyncFunction("launchSend") { view: T3ListEaseView, id: String, kind: String, composer: Int, animate: Boolean, promise: Promise ->
        view.launchSend(id, kind, composer, animate, promise)
      }
      AsyncFunction("holdEnd") { view: T3ListEaseView, block: Int, duration: Int ->
        view.holdEnd(block, duration)
      }
    }
  }
}

/** The native scroll offset always points at the measured end while following.
 * Flights and streaming can ease the paint, but neither changes that origin. */
class T3ListEaseView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private var cue: String? = null

  /** The first message has its own space below it, so that it can sit at the top of the screen. */
  var pinned = false
  var following = false
  var reservingReply = false
  private var promotion: PromotedRow? = null
  private val flights = mutableListOf<T3SendFlight>()
  var openingInset = -1.0
  var openingOffset = -1.0
  private var placing = false
  private var openingAtMessage = false
  var edgeTag = -1
  private var destination: SendDestination? = null
  private var aligning = false
  private fun edge() = if (edgeTag < 0) null else appContext.findView<View>(edgeTag)
  private var dragging = false
  private var reading = false
  private val rows = Rows()
  private val rowEase = RowEase(rows)
  private val spaceEase = SpaceEase(rows)
  private val keyboard = KeyboardFollow()

  init {
    ViewCompat.setWindowInsetsAnimationCallback(this, keyboard)
  }

  // A RenderNode retains references to the live children. A recycled cell
  // can empty it even when we never record another draw. Copy the submitted
  // pixels only on a gap, before allowing the window to submit that frame.
  private val pageBounds = Rect()
  private val origin = IntArray(2)
  private var copying = false
  private var lastPage: Bitmap? = null
  /** Since when the page is incomplete. What never completes shows as it is. */
  private var heldSince = 0L
  private val letGo = Runnable { invalidate() }
  private var holdPage = false
    set(value) {
      if (field != value) invalidate()
      field = value
    }

  override fun dispatchDraw(canvas: Canvas) {
    val page = lastPage
    if (holdPage && page != null) canvas.drawBitmap(page, 0f, 0f, null)
    else super.dispatchDraw(canvas)
  }

  private fun retainPage(): Boolean {
    if (lastPage != null || pageBounds.isEmpty || !isShown) return true
    if (copying) return false
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
    val window = appContext.currentActivity?.window ?: return true
    val page = Bitmap.createBitmap(pageBounds.width(), pageBounds.height(), Bitmap.Config.ARGB_8888)
    copying = true
    try {
      PixelCopy.request(window, Rect(pageBounds), page, { status ->
        copying = false
        if (holdPage && isAttachedToWindow && status == PixelCopy.SUCCESS) lastPage = page
        invalidate()
      }, handler)
    } catch (_: IllegalArgumentException) {
      // No surface during a window change.
      copying = false
      pageBounds.setEmpty()
    }
    return false
  }

  private var watchedUntil = 0L
  private var list: ScrollView? = null
  private var held: HeldBlock? = null
  private var disclosure: Disclosure? = null
    set(value) {
      field?.release()
      field = value
    }
  private var observed: ViewTreeObserver? = null
  private val beforeDraw = ViewTreeObserver.OnPreDrawListener {
    if (list?.isAttachedToWindow != true) follow(firstScrollView(this))
    step()
    presentPage()
  }

  // All paths, including IME changes and flights, hand off here. Never
  // replace a complete conversation with a partial window or a status row.
  private fun presentPage(): Boolean {
    val list = list
    val content = list?.getChildAt(0) as? ViewGroup
    val end = if (list == null) 0 else
      edge()?.positionIn(list)?.get(1)?.roundToInt() ?: (list.height - list.paddingBottom)
    val ready = content != null && rows.pageReady(content, end)
    val now = SystemClock.uptimeMillis()
    if (ready) {
      if (heldSince != 0L) removeCallbacks(letGo)
      heldSince = 0L
    } else if (heldSince == 0L) {
      heldSince = now
      postDelayed(letGo, HOLD_LIMIT_MS)
    }
    holdPage = !ready && now - heldSince < HOLD_LIMIT_MS
    val cover = getChildAt(childCount - 1)
    if (cover?.getTag(com.facebook.react.R.id.view_tag_native_id) == "thread-opening-bars") {
      // Expo lays siblings in sequence. The initial bars must cover the
      // list on the waiting draw, before there are any pixels to retain.
      cover.layout(0, 0, width, height)
      if (ready) cover.alpha = 0f
    }
    if (holdPage) return retainPage()
    lastPage = null
    if (!ready) {
      pageBounds.setEmpty()
      return true
    }
    getLocationInWindow(origin)
    pageBounds.set(origin[0], origin[1], origin[0] + width, origin[1] + minOf(height, end))
    return true
  }

  private fun follow(next: ScrollView?) {
    endFlights()
    disclosure = null
    destination = null
    aligning = false
    promotion = null
    placing = false
    openingAtMessage = false
    list = next
    rows.rest()
    spaceEase.reset()
    reading = false
    dragging = false
  }

  fun launchSend(id: String, kind: String, tag: Int, animate: Boolean, promise: Promise) {
    val list = list
    val content = list?.getChildAt(0) as? ViewGroup
    val composer = appContext.findView<View>(tag)
    val queue = kind == "queue"
    if (list == null || content == null || composer == null || !composer.isShown ||
        Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || !isHardwareAccelerated) {
      if (!queue) list?.toEnd()
      promise.resolve(false)
      return
    }
    val surface = generateSequence<View>(this) { it.parent as? View }
      .filterIsInstance<ViewGroup>().firstOrNull { composer.inside(it) }
    if (surface == null || flights.any { it.id == id }) {
      promise.resolve(false)
      return
    }
    promotion = null
    val glide = animate && glides()
    if (!glide) endFlights()
    if (!queue) {
      // A touch fling runs in OverScroller, separately from JS scroll animations.
      (list as? ReactScrollView)?.abortAnimation()
      (list as? HasFlingAnimator)?.getFlingAnimator()?.cancel()
      disclosure = null
      reading = false
      dragging = false
    }
    if (flights.isEmpty() || !queue) {
      val distance = maxOf(0, list.fromEnd() ?: 0)
      val cut = historyCut(distance, list.height - list.paddingBottom - list.paddingTop, resources.displayMetrics.density)
      destination = if (queue && (reading || !following)) null else SendDestination(
        list, content, composer, edge(), rows, distance, cut
      )
    }
    spaceEase.reset()
    held?.release()
    held = null
    watchedUntil = 0L
    flights.add(T3SendFlight(id, surface, composer, content, queue, kind == "promote", glide,
      promise) { endFlights() })
    postInvalidateOnAnimation()
  }

  private fun endFlights(takeOver: Boolean = false) {
    if (flights.isEmpty() || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    list?.let { scroll ->
      val content = scroll.getChildAt(0)
      if (content != null) {
        if (takeOver) {
          val before = scroll.scrollY
          scroll.scrollBy(0, -content.translationY.roundToInt())
          rows.exchanged(scroll.scrollY - before)
          reading = true
        }
        content.translationY = 0f
      }
    }
    flights.forEach { it.finish(false) }
    flights.clear()
    destination = null
  }

  private fun stepFlights(list: ScrollView, content: ViewGroup, now: Long) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    val send = flights.lastOrNull { !it.queue }
    val target = destination
    val owner = send ?: flights.last()
    val bubble = send?.destination()
    val ready = send == null || bubble != null
    if (!ready && target?.remote == true) {
      rows.note(content, list.scrollY)
      return
    }
    // While the bubble mounts, a keyboard scroll can already have changed
    // scrollY. Keep the same end and move the old rows with the composer.
    val atDestination = ready || (keyboard.running && target?.remote == false)
    if (atDestination && target != null) list.toEnd()
    rows.note(content, list.scrollY)
    val correction = target?.correction(atDestination && !list.heldAtTop(), keyboard.running) ?: 0f
    if (target != null) {
      owner.displacement = target.remaining(rows, bubble, correction)
    }
    val iterator = flights.listIterator(flights.size)
    var offset = 0f
    while (iterator.hasPrevious()) {
      val flight = iterator.previous()
      flight.laterOffset = offset + correction
      if (!flight.step(now, glides())) {
        if (flight.promote && bubble != null && !list.heldAtTop()) {
          val cell = rows.views.firstOrNull { bubble.inside(it) }
          if (cell != null) promotion = PromotedRow(flight.id, content.height - rows[cell].top - cell.height)
        }
        flight.finish(true)
        iterator.remove()
      } else {
        offset += flight.displacement * (1f - flight.progress)
      }
    }
    content.translationY = correction + offset
    if (flights.isNotEmpty()) postInvalidateOnAnimation() else {
      aligning = target != null
      destination = null
      postInvalidate()
    }
  }

  fun setCue(value: String?) {
    val changed = value != cue && value != null && cue != null
    if (value == null) {
      promotion = null
      watchedUntil = 0L
      spaceEase.reset(list?.getChildAt(0))
      rows.rest()
    }
    cue = value
    if (changed && isAttachedToWindow && ValueAnimator.areAnimatorsEnabled()) watch()
  }

  private fun watch() {
    if (held == null) watchedUntil = AnimationUtils.currentAnimationTimeMillis() + JUMP_WAIT_MS
    postInvalidateOnAnimation()
  }

  /** The reader moves the list now, and a fast finger looks like a jump. */
  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN || event.actionMasked == MotionEvent.ACTION_MOVE) {
      endFlights(takeOver = true)
    }
    if (event.actionMasked == MotionEvent.ACTION_MOVE) {
      if (!dragging) {
        disclosure = null
        aligning = false
        held?.release()
        held = null
        list?.let { spaceEase.takeOver(it) }
      }
      dragging = true
      reading = true
      watchedUntil = 0L
    }
    if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) {
      dragging = false
    }
    return super.dispatchTouchEvent(event)
  }

  fun disclose(row: View, key: String, opening: Boolean, top: Int, preceding: View?) {
    val list = list ?: return
    if (!row.inside(list)) return
    aligning = false
    spaceEase.takeOver(list)
    watchedUntil = 0L
    val prior = disclosure?.takeIf { it.key == key && it.row === row && it.opening != opening }
    val next = Disclosure(key, opening, list, row, top, prior, preceding)
    if (opening) rowEase.releaseClose()
    disclosure = next
    postInvalidateOnAnimation()
  }

  fun holdEnd(tag: Int, duration: Int) {
    val list = list ?: return
    val block = appContext.findView<View>(tag) ?: return
    val now = AnimationUtils.currentAnimationTimeMillis()
    if ((list.fromEnd() ?: return) > AT_END_PX || now < watchedUntil || held != null) return
    held = HeldBlock(block, list.getChildAt(0), rootView, now + duration)
    postInvalidateOnAnimation()
  }

  private fun step() {
    val list = list ?: return
    val content = list.getChildAt(0) as? ViewGroup ?: return
    val now = AnimationUtils.currentAnimationTimeMillis()
    // Fabric already laid out the visible cells. Until the list has their sizes
    // and the keyboard scroller has its inset, use those same views at the measured edge.
    // The jump promise clears the JS target in the same commit that ends
    // opening. Keep the native scroll position it just established.
    if (openingAtMessage && openingInset < 0) {
      reading = true
      openingAtMessage = false
    }
    if ((openingInset >= 0 || placing) && !reading && !dragging && flights.isEmpty() && disclosure == null) {
      // An initial index scroll can advance inside dispatchDraw too. Sample
      // it before mapping the target into the viewport, as for a reading scroll.
      if (following) list.toEnd() else list.computeScroll()
      rows.note(content, list.scrollY)
      if (openingInset >= 0 || (following && !rows.endIsMeasured())) {
        val density = resources.displayMetrics.density
        val physical = list.height - list.paddingBottom
        // Match the integer inset used by the keyboard scroller. The marker
        // itself can round to the neighbouring pixel as its tag becomes available.
        val estimate = if (openingInset >= 0) list.height - (openingInset * density).toInt() else physical
        val marker = edge()?.positionIn(list)?.get(1)?.roundToInt() ?: estimate
        val end = when {
          kotlin.math.abs(marker - estimate) <= AT_END_PX -> estimate
          kotlin.math.abs(marker - physical) <= AT_END_PX -> physical
          else -> marker
        }
        openingAtMessage = !following
        placing = rows.placeOpening(content, end, (openingOffset * density).roundToInt())
        return
      }
    }
    if (placing) {
      rows.rest()
      content.translationY = 0f
      placing = false
    }
    if (flights.isNotEmpty()) {
      stepFlights(list, content, now)
      return
    }
    // A jump or a read-aloud scroll is also a request to leave the end.
    // Preserve its position after JS clears the target.
    if (!following || (list as? HasFlingAnimator)?.getFlingAnimator()?.isRunning == true) reading = true
    // The IME and virtual list can finish on different frames. Hand back
    // only when the physical scroll range reaches the same presented edge.
    // The sticky composer can move before the platform dispatches
    // onPrepare or JS launches a simultaneous send. At the physical
    // end use the measured baseline from that first frame too.
    if (!aligning && !reading && !dragging && !pinned && disclosure == null && held == null) {
      val atEnd = kotlin.math.abs(list.fromEnd() ?: Int.MAX_VALUE) <= AT_END_PX
      aligning = (keyboard.running && (following || atEnd)) ||
        (atEnd && glides() && edge().endCorrection(list, content) != 0f)
    }
    if (aligning && !dragging && !reading && !list.heldAtTop()) {
      list.toEnd()
      rows.note(content, list.scrollY)
      val edgeShift = edge().endCorrection(list, content, keyboard.running)
      aligning = keyboard.running || edgeShift != 0f
      if (glides()) {
        if (spaceEase.step(content, resources.displayMetrics.density, edgeShift = edgeShift)) {
          postInvalidateOnAnimation()
        }
      } else {
        spaceEase.reset()
        content.translationY = edgeShift
      }
      return
    } else aligning = false
    // Sample the fling at this frame's animation time before measuring
    // coverage. Otherwise ScrollView can advance again during child drawing.
    if (reading && !dragging && disclosure == null) list.computeScroll()
    val fold = disclosure?.takeIf { it.attached(list) }
    if (fold == null) disclosure = null
    // Android can keep the old scrollY while a cell shrinks. Clamp to
    // today's range even when the reader stopped following before the fold.
    if (!dragging && list.scrollY > 0 && (list.fromEnd() ?: 0) < 0) list.toEnd()
    val revealing = fold?.step(list, now, glides()) == true
    // The end can be below a fully visible disclosure. Opening it is a
    // reading gesture, even if the list still reports the pre-toggle end.
    if (fold?.opening == true && revealing && (list.fromEnd() ?: 0) > AT_END_PX) reading = true
    val watching = now < watchedUntil
    if (reading && !dragging && (list.fromEnd() ?: 0) <= AT_END_PX) reading = false
    val follow = !dragging && !list.heldAtTop() && !revealing && following && !reading
    if (follow) list.toEnd()
    var moving = revealing
    held?.let {
      list.toEnd()
      it.step()
      if (now >= it.until) {
        it.release()
        held = null
      }
      moving = true
    }
    rows.note(content, list.scrollY)
    val glide = glides() && follow && held == null && !keyboard.running && !watching
    if (!glide) promotion = null
    // Anchor to the promoted card. A folded tool above it can disappear
    // on the same frame that the reply slot changes height.
    val promoted = promotion
    val card = promoted?.let { held ->
      val bubble = T3MessageBubbleView.attached.firstOrNull {
        it.messageId == held.id && it.inside(content)
      }
      bubble?.let { view -> rows.views.firstOrNull { view.inside(it) } }
    }
    if (card == null) promotion = null
    val anchor = if (glide) card?.let { rows[it].move } ?: spaceEase.visibleJump(content) else null
    val density = resources.displayMetrics.density
    if (rowEase.step(list.height, density, now, watching && fold == null, anchor,
        closing = revealing && fold?.opening == false)) moving = true
    if (anchor != null) {
      val reserve = if (card == null) 0 else {
        val measured = rows.measuredAfter(card)
        val actual = content.height - rows[card].top - card.height
        val correction = promoted.correction(actual, measured)
        // The wait, footer and actions can all unmount on separate commits.
        // Hand back only once the real rows occupy the reserved space.
        if (!reservingReply && kotlin.math.abs(actual - measured) <= 2 &&
            kotlin.math.abs(correction) <= 2) {
          promotion = null
          0
        } else correction
      }
      if (spaceEase.step(content, density, anchor, reserve = reserve)) moving = true
    } else if (held == null) {
      spaceEase.reset()
      if (!revealing) content.translationY = 0f
      if (keyboard.running && rows.scrolled != 0) list.invalidate()
    }
    rows.revealReplies(content, list.height - list.paddingBottom, follow)
    if (moving) postInvalidateOnAnimation()
  }

  /** The first message stays at the top until the reply has filled the screen below it. */
  private fun ScrollView.heldAtTop() = pinned && (getChildAt(0)?.height ?: 0) <= height

  /** Without a cue the transcript is settling, or the reader wants no motion. */
  private fun glides() = cue != null && ValueAnimator.areAnimatorsEnabled()

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    observed = viewTreeObserver.also { it.addOnPreDrawListener(beforeDraw) }
  }

  override fun onDetachedFromWindow() {
    observed?.takeIf { it.isAlive }?.removeOnPreDrawListener(beforeDraw)
    observed = null
    endFlights()
    held?.release()
    held = null
    watchedUntil = 0L
    follow(null)
    lastPage = null
    pageBounds.setEmpty()
    removeCallbacks(letGo)
    heldSince = 0L
    super.onDetachedFromWindow()
  }

  private companion object {
    /** The card is measured, and the list told about it, some frames after it mounts. */
    const val JUMP_WAIT_MS = 600L
    /** Longer than any gap a complete page follows, and short enough not to seem stuck. */
    const val HOLD_LIMIT_MS = 600L
  }
}

/** A disclosure owns only the movement caused by its change of height. The
 * saved position survives a reversal but never a drag, send or recycled cell. */
internal class Disclosure(
  val key: String,
  val opening: Boolean,
  list: ScrollView,
  val row: View,
  inset: Int,
  previous: Disclosure?,
  private val preceding: View? = null
) {
  private val height = list.getChildAt(0).height
  private val rowHeight = row.height
  private val top = row.positionIn(list)[1].roundToInt()
  private val gap = preceding?.let { top - it.positionIn(list)[1] - it.height }
  private val cap = maxOf(0, top - inset)
  private val room = list.height - list.paddingBottom - top - rowHeight
  // A reversal restores the opener's screen position even if measurements
  // further up the virtual list changed its absolute scroll offset.
  private val restore = previous?.top
  private var began: Long? = null
  private var finished = false

  fun attached(list: ScrollView) = row.isAttachedToWindow && row.inside(list)
  fun release() {
    preceding?.translationY = 0f
  }

  // Yoga shrinks the body before LegendList moves its neighbour. Keep both
  // sides of the gap together even on that first, partial commit.
  private fun alignBottom(list: ScrollView) {
    val body = preceding ?: return
    if (!body.isAttachedToWindow || gap == null) return
    val actual = row.positionIn(list)[1] - body.positionIn(list)[1] - body.height
    body.translationY += actual - gap
  }

  fun step(list: ScrollView, now: Long, animate: Boolean): Boolean {
    if (finished) return false
    alignBottom(list)
    val growth = maxOf(row.height - rowHeight, list.getChildAt(0).height - height)
    if (began == null) {
      if (row.height == rowHeight && list.getChildAt(0).height == height) return false
      began = now
    }
    val elapsed = now - (began ?: now)
    finished = elapsed >= 270 || !animate
    val target = restore ?: if (opening) top - (growth - room).coerceIn(0, cap) else top
    // Commit a close at the physical limit. The rows carry precisely the
    // displacement that scroll could not consume, including later measurements.
    val progress = if (!animate || !opening || restore != null) 1f else travel(elapsed, 270)
    val visible = row.positionIn(list)[1].roundToInt()
    val destination = top + ((target - top) * progress).roundToInt()
    val limit = maxOf(0, list.scrollY + (list.fromEnd() ?: 0))
    list.scrollTo(0, (list.scrollY + visible - destination).coerceIn(0, limit))
    if (finished) release()
    return !finished
  }
}

/** Keeps the bottom of [block] where it is until the list's [content] has caught up. */
private class HeldBlock(
  private val block: View,
  private val content: View,
  private val root: View,
  val until: Long
) {
  private val rest = bottom()

  private fun bottom() = block.positionIn(root)[1] + block.height - content.translationY

  fun step() {
    if (block.isAttachedToWindow) content.translationY = rest - bottom()
  }

  fun release() {
    content.translationY = 0f
  }
}

/** How far this list can still scroll down. */
internal fun ScrollView.fromEnd(): Int? {
  val content = getChildAt(0) ?: return null
  return content.bottom + paddingBottom - height - scrollY
}

private fun ScrollView.toEnd() {
  // JavaScript may already be scrolling smoothly to an end that has since moved.
  (this as? HasFlingAnimator)?.getFlingAnimator()?.cancel()
  val left = fromEnd() ?: return
  if (left == 0 || (left < 0 && scrollY == 0)) return
  // The reader did not scroll, so the scrollbar stays away.
  val scrollbar = isVerticalScrollBarEnabled
  isVerticalScrollBarEnabled = false
  scrollTo(0, maxOf(0, scrollY + left))
  isVerticalScrollBarEnabled = scrollbar
  // A scroll on its own is drawn a frame later, but an offset of the content at once.
  invalidate()
}
