package expo.modules.t3composereditor

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Bitmap
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.os.Build
import android.os.SystemClock
import android.view.MotionEvent
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.animation.AnimationUtils
import android.view.animation.PathInterpolator
import android.webkit.WebView
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.descendants
import com.facebook.react.uimanager.util.ReactFindViewUtil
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

    Function("coverSession") { length: Double ->
      SessionFade.cover(appContext.currentActivity, length.toFloat())
    }

    AsyncFunction("sessionMounted") { SessionFade.mounted() }.runOnQueue(Queues.MAIN)

    AsyncFunction("uncoverSession") { SessionFade.uncover() }.runOnQueue(Queues.MAIN)

    View(T3ListEaseView::class) {
      Prop("barColor") { view: T3ListEaseView, value: Int -> view.barColor = value }
      Prop("pageColor") { view: T3ListEaseView, value: Int -> view.pageColor = value }
      Prop("topInset") { view: T3ListEaseView, value: Double -> view.topInset = value }
      Prop("placedScale") { view: T3ListEaseView, value: Double -> view.placedScale = value.toFloat() }
      Prop("openingInset") { view: T3ListEaseView, value: Double -> view.openingInset = value }
      Prop("openingOffset") { view: T3ListEaseView, value: Double -> view.openingOffset = value }
      Prop("replacements") { view: T3ListEaseView, value: Int -> view.replacements = value }
      Prop("jumping") { view: T3ListEaseView, value: Boolean -> view.jumping = value }
      Prop("feedEdge") { view: T3ListEaseView, tag: Int -> view.edgeTag = tag }
      Prop("cue") { view: T3ListEaseView, value: String? -> view.setCue(value) }
      Prop("reservingReply") { view: T3ListEaseView, value: Boolean -> view.reservingReply = value }
      Prop("pinned") { view: T3ListEaseView, value: Boolean -> view.pinned = value }
      Prop("following") { view: T3ListEaseView, value: Boolean -> view.following = value }
      AsyncFunction("launchSend") { view: T3ListEaseView, id: String, kind: String, composer: Int, animate: Boolean, promise: Promise ->
        view.launchSend(id, kind, composer, animate, promise)
      }
      AsyncFunction("leaveForEnd") { view: T3ListEaseView, composer: Int, promise: Promise ->
        view.leaveForEnd(composer) { promise.resolve(it) }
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
  /** The cards over the composer follow the edge marker in ThreadDetailScreen. */
  private fun View.cardsHeight() =
    (parent as? ViewGroup)?.let { it.getChildAt(it.indexOfChild(this) + 1)?.height }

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
  private var hasTranscript = false
  private val gap = Rect()
  private val bars = Paint(Paint.ANTI_ALIAS_FLAG)
  var barColor = 0
  var pageColor = 0
    set(value) {
      field = value
      veil.shader = LinearGradient(0f, 0f, 0f, VEIL_DP * resources.displayMetrics.density,
        value and 0xffffff, value, Shader.TileMode.CLAMP)
    }
  private val veil = Paint()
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
  private var cardsHeight: Int? = null
  private var cardsGrow = false

  /** The page a send leaves from further up, how far it has gone, and since when it waits to. */
  private var leaving: LeavingPage? = null
  private var copyingLeave = false
  private var left = 0f
  private var waitsSince = 0L

  /** The reader asked for the end from far up, and the page there follows the one they leave. */
  private var leavingForEnd = false
  private var leftAt = 0L

  /** How long the first page has been taking over from the bars, and where those stood. */
  private var arriving = NOT_ARRIVING
  private var barsEnd = 0
  private var barsSide = BARS_SIDE_DP * resources.displayMetrics.density

  /** Exclude cells that kept their place from both halves of the page turn. */
  private val shared = Path()
  private var before: Bitmap? = null
  private var beforeGone = 0L
  private val beforePaint = Paint()
  private var turning = false
  var replacements = 0
    set(value) {
      if (value > field && before == null) {
        turning = true
        invalidate()
      }
      field = value
    }

  // The frames that lay out new rows can take as long as a fade, so a slow one counts as a short one.
  private var drawnAt = 0L
  private fun sinceDrawn(): Long {
    val now = AnimationUtils.currentAnimationTimeMillis()
    val passed = if (drawnAt == 0L) 0L else minOf(now - drawnAt, LONGEST_FRAME_MS)
    drawnAt = now
    return passed
  }

  override fun dispatchDraw(canvas: Canvas) {
    val page = lastPage
    if (holdPage && !crop && page != null) {
      canvas.drawBitmap(page, 0f, 0f, null)
      return
    }
    // The bars are gone before there is text to read through them.
    if (arriving != NOT_ARRIVING) {
      arriving += sinceDrawn()
      val shown = settle(maxOf(0L, arriving - BARS_WAIT_MS) * SETTLE_MS / ARRIVE_MS)
      if (shown < 1f) {
        val layer = canvas.saveLayerAlpha(0f, 0f, width.toFloat(), height.toFloat(), (255 * shown).roundToInt())
        super.dispatchDraw(canvas)
        canvas.restoreToCount(layer)
        drawBars(canvas, barsEnd, 1f - settle(arriving * SETTLE_MS / BARS_OUT_MS))
        postInvalidateOnAnimation()
        return
      }
      arriving = NOT_ARRIVING
    }
    // The list may contain the old reading position while a measured
    // scroll is outstanding. Never mix it with the placement feedback.
    if (!changingScale || gap.isEmpty) {
      super.dispatchDraw(canvas)
      drawVeil(canvas)
    }
    drawBefore(canvas)
    leaving?.let {
      it.draw(canvas, left)
      return
    }
    if (gap.isEmpty) return
    val save = canvas.save()
    canvas.clipRect(gap)
    if (crop && page != null) canvas.drawBitmap(page, 0f, 0f, null)
    else drawBars(canvas, gap.bottom, 1f)
    canvas.restoreToCount(save)
  }

  private fun drawBefore(canvas: Canvas) {
    val page = before ?: return
    beforeGone += sinceDrawn()
    if (beforeGone >= PAGE_OUT_MS + PAGE_IN_MS || dragging || flights.isNotEmpty() ||
        !ValueAnimator.areAnimatorsEnabled()) {
      before = null
      return
    }
    val save = canvas.save()
    canvas.clipRect(0f, (topInset * resources.displayMetrics.density).toFloat(), width.toFloat(), height.toFloat())
    if (!shared.isEmpty) canvas.clipOutPath(shared)
    // The ground is opaque until the old ink is gone.
    val entering = (beforeGone - PAGE_OUT_MS).coerceAtLeast(0f)
    beforePaint.color = pageColor
    beforePaint.alpha = (255 * (1f - APPEAR.getInterpolation(entering / PAGE_IN_MS))).roundToInt()
    canvas.drawPaint(beforePaint)
    if (beforeGone < PAGE_OUT_MS) {
      beforePaint.alpha = (255 * (1f - APPEAR.getInterpolation(beforeGone / PAGE_OUT_MS))).roundToInt()
      canvas.drawBitmap(page, 0f, 0f, beforePaint)
    }
    canvas.restoreToCount(save)
    postInvalidateOnAnimation()
  }

  /** What stands over the composer has no ground of its own, so rows on their way up from
   * behind it wait at the feed's end. Nothing is below that end once they are in place. */
  private fun drawVeil(canvas: Canvas) {
    val edge = edge() ?: return
    if (!spaceEase.rising || dragging || flights.isNotEmpty() || pageColor == 0 ||
        -edge.top < STATUS_DP * resources.displayMetrics.density) return
    val top = edge.positionIn(this)[1]
    if (top >= height) return
    canvas.save()
    canvas.translate(0f, top)
    canvas.drawRect(0f, 0f, width.toFloat(), height - top, veil)
    canvas.restore()
  }

  // Match OpeningBars, a rem being 14, even when the JS thread cannot mount a placeholder.
  private fun drawBars(canvas: Canvas, end: Int, strength: Float) {
    val dp = resources.displayMetrics.density
    val left = barsSide
    val span = width - 2 * left
    val bottom = end - 20 * dp
    bars.color = barColor
    bars.alpha = (26 * strength).roundToInt()
    fun bar(y: Float, fraction: Float) {
      val top = bottom - y * dp
      canvas.drawRoundRect(left, top, left + span * fraction, top + 10.5f * dp, 5.25f * dp, 5.25f * dp, bars)
    }
    canvas.drawRoundRect(left + span * .4f, bottom - 108.5f * dp, width - left, bottom - 73.5f * dp,
      14 * dp, 14 * dp, bars)
    bar(52.5f, .8f)
    bar(31.5f, 1f)
    bar(10.5f, 2f / 3f)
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

  // The rows of the page the reader leaves are recycled for the end at once.
  private fun copyLeavingPage(surface: View, composer: View, done: (LeavingPage?) -> Unit) {
    val window = appContext.currentActivity?.window
    val end = minOf(height, composer.positionIn(this)[1].roundToInt())
    if (window == null || pageBounds.isEmpty || copyingLeave || end <= 0) return done(null)
    left = 0f
    waitsSince = 0L
    val page = LeavingPage(Bitmap.createBitmap(width, end, Bitmap.Config.ARGB_8888))
    ReactFindViewUtil.findView(surface, "scroll-to-end")?.takeIf { it.isShown }?.let { disc ->
      val (x, y) = disc.positionIn(this)
      page.uncover(RectF(x, y, x + disc.width, y + disc.height)) { super.dispatchDraw(it) }
    }
    getLocationInWindow(origin)
    copyingLeave = true
    try {
      PixelCopy.request(window, Rect(origin[0], origin[1], origin[0] + width, origin[1] + end), page.pixels, { status ->
        copyingLeave = false
        done(page.takeIf { status == PixelCopy.SUCCESS })
        invalidate()
      }, handler)
    } catch (_: IllegalArgumentException) {
      copyingLeave = false
      done(null)
    }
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
    val end = if (list == null) edge()?.positionIn(this)?.get(1)?.roundToInt() ?: height else pageEnd(list)
    val scale = resources.displayMetrics.density
    if (scale != lastScale) {
      lastScale = scale
      changingScale = true
      cancelDisclosure()
    }
    // Scale placement shares the first incomplete frame’s deadline.
    val now = SystemClock.uptimeMillis()
    // A late measurement can put the whole window outside the held glide.
    // Finish placement under the copy rather than exposing empty cells.
    val overdue = heldSince != 0L && now - heldSince >= HOLD_LIMIT_MS
    val recovering = overdue && lastPage != null && before == null && !changingScale && !jumping &&
      following && !dragging && disclosure == null && flights.isEmpty() && leaving == null &&
      ValueAnimator.areAnimatorsEnabled()
    if (recovering && !turning) {
      turning = true
      postInvalidateOnAnimation()
    }
    val expired = overdue && (!recovering || now - heldSince >= 2 * HOLD_LIMIT_MS)
    // Zero means JS has an actual scroll to place. Its first laid-out
    // row can still be screens away from the requested one. Expire the
    // picture on time, then keep feedback until that scroll completes.
    if (dragging || placedScale == scale || (expired && placedScale != 0f)) changingScale = false
    val inset = (topInset * scale).roundToInt()
    val returning = disclosure?.returning == true
    // A card over the keyboard leaves a line of the page, too little to tell a whole one by.
    val strip = end - inset < height / STRIP_PART
    val ready = content != null && (strip || rows.pageReady(content, end, inset)) && !changingScale && !jumping &&
      !(returning && !rows.endIsMeasured())
    if (ready) {
      if (heldSince != 0L) removeCallbacks(letGo)
      heldSince = 0L
    } else if (heldSince == 0L && (!pageBounds.isEmpty || changingScale)) {
      heldSince = now
      postDelayed(letGo, HOLD_LIMIT_MS)
      postDelayed(letGo, 2 * HOLD_LIMIT_MS)
    }
    val cover = getChildAt(childCount - 1)?.takeIf {
      it.getTag(com.facebook.react.R.id.view_tag_native_id) == "thread-opening-bars"
    }
    if (cover != null) {
      // Expo lays siblings in sequence. The initial bars must cover the
      // list on the waiting draw, before there are any pixels to retain.
      cover.layout(0, 0, width, height)
      if (ready && cover.alpha != 0f) {
        cover.alpha = 0f
        // The page before fades into this one, so it has to be all there.
        val replaces = SessionFade.covers
        SessionFade.uncover()
        val last = (cover as? ViewGroup)?.getChildAt(cover.childCount - 1)
        if (!replaces && last != null && barColor != 0 && ValueAnimator.areAnimatorsEnabled()) {
          barsEnd = last.bottom + (20 * scale).roundToInt()
          barsSide = last.left.toFloat()
          arriving = 0L
          drawnAt = 0L
          invalidate()
        }
      }
    }
    val oldTop = gap.top
    val oldBottom = gap.bottom
    gap.setEmpty()
    val folding = disclosure?.tall == true && glides()
    val stale = holdPage && !crop
    if (turning && (pageBounds.isEmpty || dragging || !following || leaving != null ||
        flights.isNotEmpty() || !ValueAnimator.areAnimatorsEnabled())) turning = false
    val waiting = (!ready || (turning && lastPage == null)) && !dragging && !expired && !pageBounds.isEmpty && leaving == null &&
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && appContext.currentActivity?.window != null
    // A send can already be painting above an initially empty list. Once
    // there was a page to retain, its deadline still applies during sends.
    val replacing = heldSince != 0L || flights.isEmpty()
    val needsBars = !hasTranscript || changingScale || jumping
    if ((ready && folding) || (!ready && !waiting && needsBars && replacing && barColor != 0 && cover?.alpha != 1f)) {
      if (changingScale || content == null || content.width == 0) gap.set(0, inset, width, end)
      else rows.exposed(content, inset, end, gap)
    }
    // After a hold the window still shows the page from before the fold. None of it belongs
    // between the rows of this one.
    crop = folding && ready && !stale && !gap.isEmpty
    holdPage = waiting || crop
    rows.waiting = waiting
    if (oldTop != gap.top || oldBottom != gap.bottom) invalidate()
    if (holdPage) return retainPage()
    if (expired) removeCallbacks(letGo)
    if (turning && lastPage != null && ready) {
      shared.rewind()
      rows.notePage(checkNotNull(content), shared)
      before = lastPage
      beforeGone = 0L
      arriving = NOT_ARRIVING
      drawnAt = 0L
      invalidate()
    } else if (ready) {
      rows.notePage(checkNotNull(content), null)
    }
    turning = false
    lastPage = null
    if (!ready) {
      pageBounds.setEmpty()
      return true
    }
    hasTranscript = true
    getLocationInWindow(origin)
    pageBounds.set(origin[0], origin[1], origin[0] + width, origin[1] + minOf(height, end))
    return true
  }

  private fun pageEnd(list: ScrollView) =
    edge()?.positionIn(list)?.get(1)?.roundToInt() ?: (list.height - list.paddingBottom)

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
    hasTranscript = false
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
    if (!glide || leavingForEnd) endFlights()
    if (!queue) settleForEnd(list)
    if (flights.isEmpty() || !queue) {
      val distance = maxOf(0, list.fromEnd() ?: 0)
      val cut = historyCut(distance, list.height - list.paddingBottom - list.paddingTop, resources.displayMetrics.density)
      destination = if (queue && (reading || !following)) null else SendDestination(
        list, content, composer, edge(), rows, distance, cut
      )
      if (glide && destination?.remote == true) copyLeavingPage(surface, composer) {
        if (it != null && destination?.remote == true) leaving = it
      }
    }
    spaceEase.reset()
    held?.release()
    held = null
    watchedUntil = 0L
    flights.add(T3SendFlight(id, surface, composer, content, queue, kind == "promote", glide,
      promise) { endFlights() })
    postInvalidateOnAnimation()
  }

  private fun settleForEnd(list: ScrollView) {
    // A touch fling runs in OverScroller, separately from JS scroll animations.
    (list as? ReactScrollView)?.abortAnimation()
    (list as? HasFlingAnimator)?.getFlingAnimator()?.cancel()
    cancelDisclosure()
    changingScale = false
    reading = false
    dragging = false
  }

  /** Scrolling to an end pages away measures every row it passes. From there the page at the
   * end follows the one on screen instead, as it does for a message. False when it is near. */
  fun leaveForEnd(tag: Int, started: (Boolean) -> Unit) {
    val list = list
    val composer = appContext.findView<View>(tag)
    val surface = if (composer == null) null else generateSequence<View>(this) { it.parent as? View }
      .filterIsInstance<ViewGroup>().firstOrNull { composer.inside(it) }
    if (list == null || composer == null || surface == null || flights.isNotEmpty() || leavingForEnd || !glides() ||
        Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
        (list.fromEnd() ?: 0) <= list.height - list.paddingBottom) return started(false)
    copyLeavingPage(surface, composer) { page ->
      leavingForEnd = page != null && list === this.list && flights.isEmpty() && !dragging
      if (leavingForEnd) {
        settleForEnd(list)
        spaceEase.reset()
        held?.release()
        held = null
        watchedUntil = 0L
        leftAt = 0L
        leaving = page
      }
      started(leavingForEnd)
    }
  }

  private fun stepLeaving(list: ScrollView, content: ViewGroup, now: Long) {
    val inset = (topInset * resources.displayMetrics.density).roundToInt()
    val page = (leaving?.pixels?.height ?: 0) - inset
    list.toEnd()
    rows.note(content, list.scrollY)
    if (leftAt == 0L) {
      if (waitsSince == 0L) waitsSince = now
      content.translationY = 0f
      if (now - waitsSince >= LEAVE_WAIT_MS || rows.pageReady(content, pageEnd(list), inset)) leftAt = now
    }
    val gone = if (leftAt == 0L) 0f else travel(now - leftAt, if (leavingForEnd) TO_END_MS else SEND_MS)
    left = page * gone
    content.translationY = page - left
    if (gone == 1f) {
      leaving = null
      leavingForEnd = false
      aligning = true
    }
    postInvalidateOnAnimation()
  }

  private fun endFlights(takeOver: Boolean = false) {
    leaving = null
    if ((flights.isEmpty() && !leavingForEnd) || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    leavingForEnd = false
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
    if ((!ready || copyingLeave) && target?.remote == true) {
      rows.note(content, list.scrollY)
      return
    }
    // While the bubble mounts, a keyboard scroll can already have changed
    // scrollY. Keep the same end and move the old rows with the composer.
    val atDestination = ready || (keyboard.running && target?.remote == false)
    if (atDestination && target != null) list.toEnd()
    rows.note(content, list.scrollY)
    val inset = (topInset * resources.displayMetrics.density).roundToInt()
    val page = leaving?.pixels?.height?.minus(inset)
    // The old page leaves with the message, once the end can take its place.
    if (page != null && !owner.lifted) {
      if (waitsSince == 0L) waitsSince = now
      content.translationY = 0f
      if (now - waitsSince < LEAVE_WAIT_MS && !rows.pageReady(content, pageEnd(list), inset)) {
        content.translationY = page.toFloat()
        postInvalidateOnAnimation()
        return
      }
    }
    val correction = target?.correction(atDestination && !list.heldAtTop(), keyboard.running) ?: 0f
    if (target != null) {
      owner.displacement = page?.toFloat() ?: target.remaining(rows, bubble, correction)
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
    if (page != null) left = page - offset
    if (flights.isNotEmpty()) postInvalidateOnAnimation() else {
      leaving = null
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
    val cell = rows.views.firstOrNull { row.inside(it) } ?: return
    val origin = FoldOrigin(key, opening, row.layoutTop(list), list.atEnd(),
      tall = !opening && !cell.eases() && cell.height > list.height - list.paddingBottom - top,
      at = AnimationUtils.currentAnimationTimeMillis())
    val undo = previousFold?.takeIf { it.reversedBy(origin) }
    val tall = previousFold?.returnedBy(origin) == true
    previousFold = origin
    disclosure = Disclosure(opening, list, row, top, undo, top = origin.top, pinned = origin.atEnd, tall = tall,
      cell = cell)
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
    // A card that opens further grows in every frame, and the page stays on it.
    val cards = edge()?.cardsHeight()
    val grew = (cards ?: 0) - (cardsHeight ?: cards ?: 0)
    val lifted = if (cardsGrow || kotlin.math.abs(grew) < CARD_DP * resources.displayMetrics.density) 0 else grew
    cardsHeight = cards
    cardsGrow = grew != 0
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
          kotlin.math.abs(marker - physical) <= AT_END_PX -> physical
          kotlin.math.abs(marker - estimate) <= AT_END_PX -> estimate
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
    if (leavingForEnd) {
      stepLeaving(list, content, now)
      return
    }
    // A page turn already covers the change in position. Starting a second
    // glide under it can send the new cells out of the measured window.
    if (turning && following && !reading && !dragging && disclosure == null && !keyboard.running) {
      list.toEnd()
      rows.note(content, list.scrollY)
      spaceEase.reset(content)
      rowEase.step(list.height, resources.displayMetrics.density, now, false, resting = true)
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
        ((atEnd || ((strip != 0 || lifted != 0) && following)) && glides() && edge().endCorrection(list, content) != 0f)
    }
    if (aligning && !dragging && !reading && !list.heldAtTop()) {
      list.toEnd()
      rows.note(content, list.scrollY)
      val edgeShift = edge().endCorrection(list, content, keyboard.running)
      aligning = keyboard.running || edgeShift != 0f
      if (glides()) {
        if (spaceEase.step(content, resources.displayMetrics.density, edgeShift = edgeShift, strip = strip, card = lifted)) {
          postInvalidateOnAnimation()
        }
        content.translationY -= list.owed()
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
    // A card that comes or goes opens the watch too, and its own motion still has to finish.
    val glide = glides() && follow && held == null && !keyboard.running && (!watching || spaceEase.moving)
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
    val body = if (folding) fold?.body else if (glide) rows.unfolding else null
    if (rowEase.step(viewport, density, now, watching && fold == null, anchor,
        folding, (topInset * density).roundToInt(), revealing && fold?.returning == true,
        fold?.pace ?: 1f, body)) moving = true
    if (folding && body != null) content.translationY = -(fold?.ahead ?: 0).toFloat()
    if (anchor != null) {
      val reserve = if (card == null) 0 else {
        val measured = rows.measuredAfter(card)
        val unfolded = if (card === rows.unfolding) rows.late else 0
        val actual = content.height - rows[card].top - card.height + unfolded
        val correction = promoted.correction(actual, measured)
        // The wait, footer and actions can all unmount on separate commits.
        // Hand back only once the real rows occupy the reserved space.
        if (!reservingReply && kotlin.math.abs(actual - measured) <= 2 &&
            kotlin.math.abs(correction) <= 2) {
          promotion = null
          0
        } else correction
      }
      if (spaceEase.step(content, density, anchor, reserve = reserve, card = lifted)) moving = true
      content.translationY -= list.owed()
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

  /** How far the list has yet to scroll for a row that opens. */
  private fun ScrollView.owed() = ((fromEnd() ?: 0) + rows.late).coerceIn(0, maxOf(0, rows.late))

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
    before = null
    turning = false
    arriving = NOT_ARRIVING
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
    const val STRIP_PART = 8
    const val ARRIVE_MS = 220L
    const val BARS_OUT_MS = 140L
    const val BARS_WAIT_MS = 50L
    const val BARS_SIDE_DP = 16f
    const val NOT_ARRIVING = -1L
    const val PAGE_OUT_MS = 90f
    const val PAGE_IN_MS = 150f
    val APPEAR = PathInterpolator(.3f, .3f, .4f, 1f)
    const val LONGEST_FRAME_MS = 34L
    /** The rows at the end mount within a few frames. The message must not seem stuck. */
    const val LEAVE_WAIT_MS = 250L
    /** A page passes on the way to the end. A message that brings it along keeps its own time. */
    const val TO_END_MS = 400L
    /** Between the feed's end and the first control over the composer. */
    const val VEIL_DP = 8f
    /** The least that arrives or leaves as a card. */
    const val CARD_DP = 24f
    /** More than the plain gap under a feed: something stands over the composer. */
    const val STATUS_DP = 24f
  }
}

/** What a page looked like when the reader left it, without the control that floats over it. */
private class LeavingPage(val pixels: Bitmap) {
  private var under: Bitmap? = null
  private val covered = RectF()
  private val disc = Path()

  fun uncover(area: RectF, drawPage: (Canvas) -> Unit) {
    val behind = Bitmap.createBitmap(area.width().toInt(), area.height().toInt(), Bitmap.Config.ARGB_8888)
    val canvas = Canvas(behind)
    canvas.translate(-area.left, -area.top)
    try {
      drawPage(canvas)
    } catch (_: IllegalStateException) {
      // An image kept in graphics memory cannot be drawn here. The control stays in the picture.
      return
    }
    covered.set(area)
    disc.addOval(area, Path.Direction.CW)
    under = behind
  }

  fun draw(canvas: Canvas, left: Float) {
    val whole = canvas.save()
    canvas.translate(0f, -left)
    val behind = under
    if (behind == null) canvas.drawBitmap(pixels, 0f, 0f, null) else {
      val page = canvas.save()
      canvas.clipOutPath(disc)
      canvas.drawBitmap(pixels, 0f, 0f, null)
      canvas.restoreToCount(page)
      canvas.clipPath(disc)
      canvas.drawBitmap(behind, covered.left, covered.top, null)
    }
    canvas.restoreToCount(whole)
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
  tall: Boolean = false,
  private val cell: View = row
) {
  private val height = list.getChildAt(0).height
  private val room = list.height - list.paddingBottom - top - rowHeight
  private val cellHeight = cell.height
  private var began: Long? = null

  /** A close is over sooner than an open. */
  val pace = if (opening) 1f else FOLD_CLOSE_PACE

  /** The cell, when what opens in it animates its own height. */
  var body: View? = null
    private set
  private val grown = ArrayDeque<Int>()

  /** How far below the end the list knows of the reader already is. */
  var ahead = 0
    private set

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
    if (began == null) {
      began = now
      if (animate && cell.height != cellHeight && cell.eases()) this.body = cell
    }
    if (this.body != null) return follow(list, now, extent)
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
    finished = !animate || (now - checkNotNull(began)) * pace >= SETTLE_MS
    return true
  }

  // The body moves a little in every frame, so the scroll goes along with
  // it instead of straight to where the whole fold ends.
  private fun follow(list: ScrollView, now: Long, extent: Int): Boolean {
    val change = cell.height - cellHeight
    val moved = kotlin.math.abs(change)
    val before = grown.firstOrNull() ?: 0
    // Only what grew in the last frames can still be unknown to the list.
    val late = (change - extent).coerceIn(minOf(0, change - before), maxOf(0, change - before))
    val limit = maxOf(0, list.scrollY + (list.fromEnd() ?: 0))
    val end = maxOf(0, limit + late)
    val origin = list.scrollY + row.layoutTop(list)
    val target = when {
      undo != null -> origin - top - (undo.top - top).coerceIn(-moved, moved)
      opening -> origin - top + (change - maxOf(0, room)).coerceIn(0, maxOf(0, top - inset))
      pinned -> end
      else -> origin - top - minOf(maxOf(0, inset - top), moved)
    }.coerceIn(0, end)
    val y = minOf(target, limit)
    ahead = target - y
    if (list.scrollY != y) {
      list.scrollTo(0, y)
      list.invalidate()
    }
    grown.addLast(change)
    if (grown.size > LATE_FRAMES) grown.removeFirst()
    val elapsed = now - checkNotNull(began)
    finished = elapsed >= FOLD_LIMIT_MS ||
      (elapsed >= SETTLE_MS / 2 && grown.all { it == change } && late == 0)
    return true
  }
}

/** Whether something in this row opens and closes by its own animated height. */
private fun View.eases() = foldBodies().any()

/** Whether it is doing so now. An open body is as high as what is in it. */
internal fun View.unfolds() = foldBodies().any { it.height != it.getChildAt(0)?.height }

private fun View.foldBodies() = descendants().filterIsInstance<ViewGroup>().filter {
  it.getTag(com.facebook.react.R.id.view_tag_native_id) == "fold-body"
}

internal const val FOLD_CLOSE_PACE = 4f / 3f
private const val FOLD_LIMIT_MS = 1200L
internal const val LATE_FRAMES = 5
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
