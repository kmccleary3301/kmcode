package expo.modules.t3composereditor

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Bitmap
import android.graphics.Paint
import android.graphics.Rect
import android.os.Build
import android.os.SystemClock
import android.view.MotionEvent
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.animation.AnimationUtils
import android.webkit.WebView
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.descendants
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

    AsyncFunction("disclose") { tag: Int, key: String, opening: Boolean, top: Double ->
      val row = appContext.findView<View>(tag) ?: return@AsyncFunction
      val feed = generateSequence<View>(row) { it.parent as? View }
        .filterIsInstance<T3ListEaseView>().firstOrNull() ?: return@AsyncFunction
      feed.disclose(row, key, opening, (top * row.resources.displayMetrics.density).roundToInt())
    }.runOnQueue(Queues.MAIN)

    // JavaScript learns of a scroll some frames late. Measure the message against the
    // offset the list is drawn at, or the correction misses by what lies between.
    AsyncFunction("place") { tag: Int, text: String? ->
      val row = appContext.findView<View>(tag)
      val list = generateSequence(row?.parent as? View) { it.parent as? View }
        .filterIsInstance<ScrollView>().firstOrNull()
      if (row == null || list == null) return@AsyncFunction null
      val density = row.resources.displayMetrics.density
      val top = row.layoutTop(list) + list.scrollY
      mapOf(
        "scroll" to list.scrollY / density,
        "end" to (list.scrollY + maxOf(0, list.fromEnd() ?: 0)) / density,
        "top" to top / density,
        "height" to row.height / density,
        "hit" to text?.let(row::textTop)?.let { (top + it) / density }
      )
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("pageReady") { tag: Int, navigation: Int, promise: Promise ->
      val root = appContext.findView<ViewGroup>(tag)
      val page = root?.descendants?.filterIsInstance<WebView>()?.firstOrNull()
      if (root == null || page == null) {
        promise.resolve(false)
        return@AsyncFunction
      }
      page.postVisualStateCallback(navigation.toLong(), object : WebView.VisualStateCallback() {
        override fun onComplete(requestId: Long) {
          promise.resolve(page.inside(root))
        }
      })
    }.runOnQueue(Queues.MAIN)

    View(T3ListEaseView::class) {
      Prop("barColor") { view: T3ListEaseView, value: Int -> view.barColor = value }
      Prop("topInset") { view: T3ListEaseView, value: Double -> view.topInset = value }
      Prop("placedScale") { view: T3ListEaseView, value: Double -> view.placedScale = value.toFloat() }
      Prop("openingInset") { view: T3ListEaseView, value: Double -> view.openingInset = value }
      Prop("openingOffset") { view: T3ListEaseView, value: Double -> view.openingOffset = value }
      Prop("jumping") { view: T3ListEaseView, value: Boolean -> view.jumping = value }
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
  var topInset = 0.0
  var placedScale = resources.displayMetrics.density
  private var lastScale = placedScale
  private var changingScale = false
  var openingInset = -1.0
  var openingOffset = -1.0
  var jumping = false
    set(value) {
      field = value
      invalidate()
    }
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
  private val gap = Rect()
  private val bars = Paint(Paint.ANTI_ALIAS_FLAG)
  var barColor = 0
  private var crop = false
  private var heldSince = 0L
  private val letGo = Runnable { invalidate() }
  private var holdPage = false
    set(value) {
      if (field != value) invalidate()
      field = value
    }
  private var steppedAt = 0L
  private var edgeTop: Int? = null

  override fun dispatchDraw(canvas: Canvas) {
    val page = lastPage
    if (holdPage && !crop && page != null) {
      canvas.drawBitmap(page, 0f, 0f, null)
      return
    }
    // The list may contain the old reading position while a measured
    // scroll is outstanding. Never mix it with the placement feedback.
    if (!changingScale || gap.isEmpty) super.dispatchDraw(canvas)
    if (gap.isEmpty) return
    val save = canvas.save()
    canvas.clipRect(gap)
    if (crop && page != null) canvas.drawBitmap(page, 0f, 0f, null)
    else drawBars(canvas)
    canvas.restoreToCount(save)
  }

  // Match OpeningBars even when the JS thread cannot mount a placeholder.
  private fun drawBars(canvas: Canvas) {
    val dp = resources.displayMetrics.density
    val left = 20 * dp
    val span = width - 2 * left
    val bottom = gap.bottom - 20 * dp
    bars.color = barColor
    bars.alpha = 26
    fun bar(y: Int, fraction: Float) {
      val top = bottom - y * dp
      canvas.drawRoundRect(left, top, left + span * fraction, top + 12 * dp, 6 * dp, 6 * dp, bars)
    }
    canvas.drawRoundRect(left + span * .4f, bottom - 124 * dp, width - left, bottom - 84 * dp,
      16 * dp, 16 * dp, bars)
    bar(60, .8f)
    bar(36, 1f)
    bar(12, 2f / 3f)
  }

  private fun retainPage(): Boolean {
    if (lastPage != null || pageBounds.isEmpty || !isShown) return true
    if (copying) return false
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
    val window = appContext.currentActivity?.window ?: return true
    val page = Bitmap.createBitmap(pageBounds.width(), pageBounds.height(), Bitmap.Config.ARGB_8888)
    copying = true
    try {
      PixelCopy.request(window, Rect(pageBounds), page, { status ->
        copying = false
        if (holdPage && isAttachedToWindow) {
          if (status == PixelCopy.SUCCESS) lastPage = page else pageBounds.setEmpty()
        }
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
  private var previousFold: FoldOrigin? = null

  private fun cancelDisclosure() {
    disclosure = null
    previousFold = null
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
    val end = if (list == null) edge()?.positionIn(this)?.get(1)?.roundToInt() ?: height else
      edge()?.positionIn(list)?.get(1)?.roundToInt() ?: (list.height - list.paddingBottom)
    val scale = resources.displayMetrics.density
    if (scale != lastScale) {
      lastScale = scale
      changingScale = true
      cancelDisclosure()
    }
    // Scale placement shares the first incomplete frame’s deadline.
    val now = SystemClock.uptimeMillis()
    val expired = heldSince != 0L && now - heldSince >= HOLD_LIMIT_MS
    // Zero means JS has an actual scroll to place. Its first laid-out
    // row can still be screens away from the requested one. Expire the
    // picture on time, then keep feedback until that scroll completes.
    if (dragging || placedScale == scale || (expired && placedScale != 0f)) changingScale = false
    val inset = (topInset * scale).roundToInt()
    val returning = disclosure?.returning == true
    val ready = content != null && rows.pageReady(content, end, inset) && !changingScale && !jumping &&
      !(returning && !rows.endIsMeasured())
    if (ready) {
      if (heldSince != 0L) removeCallbacks(letGo)
      heldSince = 0L
    } else if (heldSince == 0L && (!pageBounds.isEmpty || changingScale)) {
      heldSince = now
      postDelayed(letGo, HOLD_LIMIT_MS)
    }
    val cover = getChildAt(childCount - 1)?.takeIf {
      it.getTag(com.facebook.react.R.id.view_tag_native_id) == "thread-opening-bars"
    }
    if (cover != null) {
      // Expo lays siblings in sequence. The initial bars must cover the
      // list on the waiting draw, before there are any pixels to retain.
      cover.layout(0, 0, width, height)
      if (ready) cover.alpha = 0f
    }
    val oldTop = gap.top
    val oldBottom = gap.bottom
    gap.setEmpty()
    val folding = disclosure?.tall == true && glides()
    val waiting = !ready && !dragging && !expired && !pageBounds.isEmpty &&
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && appContext.currentActivity?.window != null
    // A send can already be painting above an initially empty list. Once
    // there was a page to retain, its deadline still applies during sends.
    val replacing = heldSince != 0L || flights.isEmpty()
    if ((ready && folding) || (!ready && !waiting && replacing && barColor != 0 && cover?.alpha != 1f)) {
      if (changingScale || content == null || content.width == 0) gap.set(0, inset, width, end)
      else rows.exposed(content, inset, end, gap)
    }
    crop = folding && ready && !gap.isEmpty
    holdPage = waiting || crop
    if (oldTop != gap.top || oldBottom != gap.bottom) invalidate()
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
    changingScale = false
    cancelDisclosure()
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
      cancelDisclosure()
      changingScale = false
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
        cancelDisclosure()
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

  fun disclose(row: View, key: String, opening: Boolean, top: Int) {
    val list = list ?: return
    if (!row.inside(list)) return
    aligning = false
    spaceEase.takeOver(list)
    watchedUntil = 0L
    (list as? ReactScrollView)?.abortAnimation()
    val cell = rows.views.firstOrNull { row.inside(it) } ?: row
    val origin = FoldOrigin(key, opening, row.layoutTop(list), list.atEnd(),
      tall = !opening && cell.height > list.height - list.paddingBottom - top,
      at = AnimationUtils.currentAnimationTimeMillis())
    val undo = previousFold?.takeIf { it.reversedBy(origin) }
    val tall = previousFold?.returnedBy(origin) == true
    previousFold = origin
    disclosure = Disclosure(opening, list, row, top, undo, top = origin.top, pinned = origin.atEnd, tall = tall)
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
    // The first drawn frame continues from the picture, not from where the
    // motion would have been by then.
    if (holdPage && !crop) {
      spaceEase.stall(now - steppedAt)
      rows.stall(now - steppedAt)
    }
    steppedAt = now
    // The strip above the composer takes and returns its space in one layout.
    // Typing and the keyboard move the composer itself, and stay direct.
    val top = edge()?.top
    val strip = (edgeTop ?: top ?: 0) - (top ?: 0)
    edgeTop = top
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
    // end use the measured baseline from that first frame too. A strip can
    // leave with the commit that adds a row, before the scroll follows it.
    if (!aligning && !reading && !dragging && !pinned && disclosure == null && held == null) {
      val atEnd = kotlin.math.abs(list.fromEnd() ?: Int.MAX_VALUE) <= AT_END_PX
      aligning = (keyboard.running && (following || atEnd)) ||
        ((atEnd || (strip != 0 && following)) && glides() && edge().endCorrection(list, content) != 0f)
    }
    if (aligning && !dragging && !reading && !list.heldAtTop()) {
      list.toEnd()
      rows.note(content, list.scrollY)
      val edgeShift = edge().endCorrection(list, content, keyboard.running)
      aligning = keyboard.running || edgeShift != 0f
      if (glides()) {
        if (spaceEase.step(content, resources.displayMetrics.density, edgeShift = edgeShift, strip = strip)) {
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
    // A failed page is a measured collapse too. Its first Yoga layout
    // precedes the virtualizer's correction of the rest of the list.
    if (!dragging && disclosure == null) {
      val inset = (topInset * resources.displayMetrics.density).roundToInt()
      rows.shrinkingPage(inset)?.let { page ->
        // A collapse takes over scroll positioning just like an explicit fold.
        // Otherwise ScrollView can fling past the checked rows during draw.
        (list as? ReactScrollView)?.abortAnimation()
        val previous = rows[page]
        disclosure = Disclosure(false, list, page, inset, null, previous.height, previous.top - rows.scroll, !reading)
      }
    }
    val fold = disclosure?.takeIf { it.attached(list) }
    if (fold == null) disclosure = null
    // Android can keep the old scrollY while a cell shrinks. Clamp to
    // today's range even when the reader stopped following before the fold.
    if (!dragging && list.scrollY > 0 && (list.fromEnd() ?: 0) < 0) list.toEnd()
    val revealing = fold?.step(list, now, glides()) == true
    if (revealing) reading = !list.atEnd()
    if (fold?.finished == true) disclosure = null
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
    val seen = rows.scroll
    val resting = rows.scrolled == 0
    rows.note(content, list.scrollY)
    // Android clamps once for all the rows that shrink in one frame. The list allows for
    // a clamp per row, so near the end two failed pages would leave the reader off by one.
    if (reading && resting && !dragging && !revealing && !jumping && rows.growth < 0 &&
        seen > list.scrollY + (list.fromEnd() ?: 0)) {
      val before = list.scrollY
      list.scrollBy(0, rows.slip(list.height))
      rows.exchanged(list.scrollY - before)
    }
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
    val folding = revealing && glides()
    val viewport = if (folding) list.height - list.paddingBottom else list.height
    if (rowEase.step(viewport, density, now, watching && fold == null, anchor,
        folding, (topInset * density).roundToInt(), revealing && fold?.returning == true)) moving = true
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

// Only geometry controls scroll. Reading getLocationInWindow here would add
// the survivor's unfinished translation back into scrollY on every draw.
internal fun View.layoutTop(list: View): Int {
  var view = this
  var y = 0
  while (view !== list) {
    val parent = view.parent as View
    y += view.top - parent.scrollY
    view = parent
  }
  return y
}

/** Where [wanted] starts below the top of this row. Markup and spacing do not survive the way
 * into a text view, so only letters and digits are compared. */
internal fun View.textTop(wanted: String): Int? {
  val letters = wanted.filter(Char::isLetterOrDigit)
  if (letters.isEmpty()) return null
  val page = StringBuilder()
  val starts = descendants().filterIsInstance<TextView>().map { view ->
    val start = page.length
    view.text.forEach { if (it.isLetterOrDigit()) page.append(it) }
    start to view
  }.toList()
  // The address of a link is in the message but not on the screen.
  val at = listOf(letters, letters.take(LEAD)).map { page.indexOf(it) }.firstOrNull { it >= 0 } ?: return null
  val (start, view) = starts.last { it.first <= at }
  var left = at - start
  val offset = view.text.indexOfFirst { it.isLetterOrDigit() && left-- == 0 }
  val layout = view.layout ?: return null
  return view.layoutTop(this) + view.totalPaddingTop + layout.getLineTop(layout.getLineForOffset(offset))
}

private fun ScrollView.atEnd() = (fromEnd() ?: 0) <= AT_END_PX

internal data class FoldOrigin(
  val key: String,
  val opening: Boolean,
  val top: Int,
  val atEnd: Boolean,
  /** The message closes on more text than the screen holds. */
  val tall: Boolean = false,
  val at: Long = 0L
) {
  // A close only has a scroll to undo if the shrinking end pushed its opener down.
  fun reversedBy(next: FoldOrigin) = key == next.key && opening != next.opening &&
    (opening || (next.atEnd && next.top > top))

  /** The second of two quick presses, before or after the close has run. */
  fun returnedBy(next: FoldOrigin) = tall && next.opening && key == next.key && next.at - at <= RETURN_MS
}

internal class Disclosure(
  private val opening: Boolean,
  list: ScrollView,
  private val row: View,
  private val inset: Int,
  private val undo: FoldOrigin?,
  private val rowHeight: Int = row.height,
  private val top: Int = row.layoutTop(list),
  private val pinned: Boolean = list.atEnd(),
  tall: Boolean = false
) {
  private val height = list.getChildAt(0).height
  private val room = list.height - list.paddingBottom - top - rowHeight
  private var began: Long? = null

  /** More text leaves, or comes back, than the screen holds. */
  var tall = tall
    private set

  /** A tall close that turned back ends on the page it began with. Rolling all of its text past
   * would be the only motion left, so that page stays until its rows are there again. */
  val returning get() = opening && tall
  var finished = false
    private set

  fun attached(list: ScrollView) = row.isAttachedToWindow && row.inside(list)

  // Yoga and LegendList can commit separately. Resolve the same destination
  // against each new layout. RowEase carries all remaining screen movement.
  fun step(list: ScrollView, now: Long, animate: Boolean): Boolean {
    val extent = list.getChildAt(0).height - height
    val body = row.height - rowHeight
    if (began == null && body == 0 && extent == 0) return false
    if (began == null) began = now
    if (!opening && maxOf(rowHeight, row.height - extent) > list.height - list.paddingBottom - inset) {
      tall = true
    }
    val limit = maxOf(0, list.scrollY + (list.fromEnd() ?: 0))
    val origin = list.scrollY + row.layoutTop(list)
    val target = when {
      undo?.atEnd == true -> limit
      undo != null -> origin - undo.top
      !opening && pinned -> limit
      opening -> origin - top +
        (maxOf(body, extent) - room).coerceIn(0, maxOf(0, top - inset))
      else -> origin - top -
        minOf(maxOf(0, inset - top), maxOf(0, -body, -extent))
    }
    val y = target.coerceIn(0, limit)
    if (list.scrollY != y) {
      list.scrollTo(0, y)
      list.invalidate()
    }
    finished = !animate || now - checkNotNull(began) >= FOLD_MS
    return true
  }
}

internal const val FOLD_MS = 270L
private const val LEAD = 24

/** A second press counts for 500 ms. The rest is the way from the touch to here. */
private const val RETURN_MS = 700L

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
