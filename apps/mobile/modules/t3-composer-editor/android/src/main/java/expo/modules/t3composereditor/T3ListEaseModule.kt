package expo.modules.t3composereditor

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.os.Build
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.animation.AnimationUtils
import android.widget.ScrollView
import androidx.core.view.ViewCompat
import com.facebook.react.views.scroll.ReactScrollViewHelper.HasFlingAnimator
import com.facebook.react.views.scroll.ReactScrollViewHelper.HasScrollState
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView
import kotlin.math.abs
import kotlin.math.roundToInt

class T3ListEaseModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3ListEase")

    View(T3ListEaseView::class) {
      Prop("cue") { view: T3ListEaseView, value: String? -> view.setCue(value) }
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

/**
 * Wraps the transcript. When [cue] changes, a card or a step takes or gives back room, and rows are
 * about to jump. [RowEase] turns that into a glide.
 *
 * A question card shrinks the list instead, a little each frame. JavaScript hears of each height
 * some frames late, so a list at its end is kept there here until the card has settled.
 *
 * The composer grows a line at a time over the list, which takes that as padding. The library scrolls
 * by the same amount but can miss a step, so [ComposerRoom] keeps a list at its end there too, and
 * [LostEnd] goes the rest of the way after the keyboard or a send.
 *
 * [holdEnd] does the same for a block inside a row that changes height over a few frames.
 *
 * While the whole transcript still fits on screen, [SpaceEase] does it for every new line, and
 * [KeyboardFollow] keeps it on the composer as the keyboard moves. Once it is longer, [EndFollow]
 * hands the scroll that follows a reply to [SpaceEase] as well.
 */
class T3ListEaseView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private var cue: String? = null

  /** The first message has its own space below it, so that it can sit at the top of the screen. */
  var pinned = false
  var following = false
  private val flights = mutableListOf<T3SendFlight>()
  private var cut = 0
  private var dragging = false
  private var reading = false
  private val rows = Rows()
  private val rowEase = RowEase(rows)
  private val spaceEase = SpaceEase(rows)
  private val keyboard = KeyboardFollow { list?.takeIf { free() && flights.isEmpty() } }

  init {
    ViewCompat.setWindowInsetsAnimationCallback(this, keyboard)
  }

  private var watchedUntil = 0L
  private var list: ScrollView? = null
  private var keptUntil = 0L
  private val room = ComposerRoom()
  private val lostEnd = LostEnd()
  private val endFollow = EndFollow()
  private var held: HeldBlock? = null
  private var observed: ViewTreeObserver? = null
  private val beforeDraw = ViewTreeObserver.OnPreDrawListener {
    step()
    true
  }
  private val listResized = OnLayoutChangeListener { _, _, top, _, bottom, _, oldTop, _, oldBottom ->
    val shrunk = (oldBottom - oldTop) - (bottom - top)
    val now = AnimationUtils.currentAnimationTimeMillis()
    val offset = list?.fromEnd()
    if (shrunk < 0 || list?.heldAtTop() == true) {
      keptUntil = 0L
    } else if (shrunk > 0 && offset != null && (offset <= shrunk + AT_END_PX || now < keptUntil)) {
      keptUntil = now + KEEP_END_MS
    }
  }

  override fun dispatchDraw(canvas: Canvas) {
    // The list mounts after this view, and again for another thread.
    if (list?.isAttachedToWindow != true) follow(firstScrollView(this))
    super.dispatchDraw(canvas)
  }

  private fun follow(next: ScrollView?) {
    endFlights()
    list?.removeOnLayoutChangeListener(listResized)
    list = next
    next?.addOnLayoutChangeListener(listResized)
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
    val glide = animate && glides()
    if (!glide) endFlights()
    if (!queue) {
      reading = false
      dragging = false
      val distance = maxOf(0, list.fromEnd() ?: 0)
      cut = historyCut(distance, list.height - list.paddingBottom - list.paddingTop, resources.displayMetrics.density)
    }
    val from = if (flights.isEmpty()) content.translationY else 0f
    spaceEase.reset()
    held?.release()
    held = null
    room.release()
    lostEnd.release()
    watchedUntil = 0L
    keptUntil = 0L
    flights.add(T3SendFlight(id, surface, composer, content, queue, kind == "promote", glide,
      promise, AnimationUtils.currentAnimationTimeMillis(), from) { endFlights() })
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
    cut = 0
  }

  private fun stepFlights(list: ScrollView, content: ViewGroup, now: Long) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    val follow = flights.any { !it.queue } || (!reading && following)
    if (follow) list.toEnd()
    rows.note(content, list.scrollY)
    val jump = spaceEase.visibleJump(content) + rows.scrolled - cut
    cut = 0
    if (follow) flights.last().displacement += jump
    val iterator = flights.listIterator(flights.size)
    var offset = 0f
    while (iterator.hasPrevious()) {
      val flight = iterator.previous()
      flight.laterOffset = offset
      if (!flight.step(now, glides())) {
        flight.finish(true)
        iterator.remove()
      } else {
        offset += flight.displacement * (1f - flight.progress)
      }
    }
    val viewport = list.height - list.paddingBottom - list.paddingTop
    content.translationY = if (abs(offset) >= viewport) 0f else offset
    endFollow.step(list, content, false, false)
    if (flights.isNotEmpty()) postInvalidateOnAnimation()
  }

  fun setCue(value: String?) {
    val changed = value != cue && value != null && cue != null
    if (value == null) spaceEase.reset(list?.getChildAt(0))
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
        held?.release()
        held = null
        list?.let { spaceEase.takeOver(it) }
      }
      dragging = true
      reading = true
      watchedUntil = 0L
      keptUntil = 0L
      room.release()
      lostEnd.leave()
    }
    if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) {
      dragging = false
    }
    return super.dispatchTouchEvent(event)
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
    if (flights.isNotEmpty()) {
      stepFlights(list, content, now)
      return
    }
    list.dropOldScroll()
    val watching = now < watchedUntil
    var moving = watching || now < keptUntil
    if (now < keptUntil) list.toEnd()
    val busy = keyboard.running
    val follows = !busy && !watching && held == null && glides()
    if (reading && !dragging && (list.fromEnd() ?: 0) <= AT_END_PX) reading = false
    // Follow belongs to the viewport. Server completion, the last text remeasure
    // and the buttons can arrive on different frames of the same movement.
    val keepTail = following && !reading && !keyboard.running &&
      !watching && held == null && glides()
    if (!following || reading) spaceEase.releaseRoom(list)
    val followed = endFollow.step(list, content, follows && !reading, keepTail && !list.heldAtTop())
    if (!keepTail) {
      if (followed < 0) spaceEase.giveBack(-followed) else spaceEase.hold(followed.toFloat())
    }
    if (room.step(list, content, now, busy || dragging)) moving = true
    if (list.heldAtTop() || watching) lostEnd.release()
    val short = lostEnd.step(list, content, now, busy)
    if (short != 0) {
      list.toEnd()
      if (glides() && !keepTail) spaceEase.hold(short.toFloat())
    }
    if (lostEnd.pending) moving = true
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
    val anchor = if (keepTail) spaceEase.visibleJump(content) else null
    if (rowEase.step(list.height, resources.displayMetrics.density, now, watching, anchor)) moving = true
    if (keyboard.step(list, content)) {
      if (!keyboard.follows) spaceEase.glideFrom(content.translationY)
      moving = true
    } else if (
      spaceEase.step(
        content, resources.displayMetrics.density, free() && !reading, keepTail,
        anchor = anchor ?: 0
      )
    ) {
      moving = true
    }
    if (moving) postInvalidateOnAnimation()
  }

  /** The first message stays at the top until the reply has filled the screen below it. */
  private fun ScrollView.heldAtTop() = pinned && (getChildAt(0)?.height ?: 0) <= height

  /** Whether the transcript as a whole may be moved. */
  private fun free() =
    !pinned &&
      held == null &&
      AnimationUtils.currentAnimationTimeMillis() >= watchedUntil &&
      glides()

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
    keptUntil = 0L
    watchedUntil = 0L
    follow(null)
    super.onDetachedFromWindow()
  }

  private companion object {
    /** The card is measured, and the list told about it, some frames after it mounts. */
    const val JUMP_WAIT_MS = 600L
    const val KEEP_END_MS = 200L
    const val AT_END_PX = 2
  }
}

/** Keeps a list at its end while only its bottom padding changes. */
private class ComposerRoom {
  private var padding = -1
  private var height = 0
  private var atEnd = false
  private var until = 0L

  fun step(list: ScrollView, content: View, now: Long, busy: Boolean): Boolean {
    if (busy || content.height != height) {
      until = 0L
    } else if (atEnd && list.paddingBottom != padding) {
      until = now + CATCH_UP_MS
    }
    val keeps = now < until
    if (keeps) list.toEnd()
    padding = list.paddingBottom
    height = content.height
    atEnd = keeps || abs(list.fromEnd() ?: 0) <= ROUNDING_PX
    return keeps
  }

  fun release() {
    until = 0L
  }

  private companion object {
    /** The library scrolls a frame or two after the padding. */
    const val CATCH_UP_MS = 50L
    const val ROUNDING_PX = 2
  }
}

/**
 * With a keyboard, a composer and a sent message all moving at once, the library can leave the list
 * a line short of its end, and the transcript would stop following the reply. This looks once
 * everything is still.
 */
private class LostEnd {
  /** The list belongs at its end, but may not be there yet. */
  var pending = false
    private set

  /** The reader took the list somewhere else while it was busy. */
  private var left = false
  private var atEnd = false
  private var movedAt = 0L
  private var scroll = 0
  private var padding = 0
  private var height = 0

  /** Returns how far the list came to rest from its end, once, or 0. */
  fun step(list: ScrollView, content: View, now: Long, busy: Boolean): Int {
    if (!busy) left = false
    if (busy && !left && atEnd) pending = true
    if (busy || list.scrollY != scroll || list.paddingBottom != padding || content.height != height) {
      movedAt = now
    }
    scroll = list.scrollY
    padding = list.paddingBottom
    height = content.height
    val short = list.fromEnd() ?: 0
    atEnd = abs(short) <= ROUNDING_PX
    if (!pending || now - movedAt < STILL_MS) return 0
    pending = false
    return if (atEnd || abs(short) > list.height / 4) 0 else short
  }

  fun release() {
    pending = false
  }

  fun leave() {
    pending = false
    left = true
  }

  private companion object {
    const val STILL_MS = 80L
    const val ROUNDING_PX = 2
  }
}

/**
 * JavaScript scrolls to the end after every new line of a reply. React Native gives each of those
 * scrolls a start and a stop of its own and the same short time, however far it goes.
 */
private class EndFollow {
  /** The list was at its end, and has not been scrolled since. */
  private var atEnd = false
  private var scroll = 0
  private var height = 0

  /**
   * Puts a list that [follows] its end there at once. Returns how far that was, or 0. A new row can
   * be too tall for a frame or two, until it is measured. The list then falls back by itself, and
   * this returns by how much, below 0.
   */
  fun step(list: ScrollView, content: View, follows: Boolean, tracksEnd: Boolean): Int {
    val left = list.fromEnd() ?: return 0
    val target = list.smoothScrollTarget()
    if (target == null && list.scrollY != scroll) atEnd = false
    var taken = 0
    val targetsEnd = target != null && abs(target - list.scrollY - left) <= ROUNDING_PX
    // A single commit can add more than a screen. Read the actual end on each
    // remeasure and cancel the library's independent, fixed-duration animator.
    val take = if (tracksEnd) content.height != height || targetsEnd
      else atEnd && left <= list.height / 2 && targetsEnd
    if (follows && left > 0 && take) {
      list.toEnd()
      taken = left
    } else if (follows && content.height < height && left == 0 && list.scrollY < scroll) {
      taken = list.scrollY - scroll
    }
    height = content.height
    scroll = list.scrollY
    if (abs(list.fromEnd() ?: 0) <= ROUNDING_PX) atEnd = true
    return taken
  }

  private companion object {
    const val ROUNDING_PX = 2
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

/**
 * A list put at its end in one step may still be scrolling smoothly to where its end was. React
 * Native lets that run on, and it would carry the list back.
 */
private fun ScrollView.dropOldScroll() {
  val animator = (this as? HasFlingAnimator)?.getFlingAnimator() ?: return
  if (animator.isRunning && fromEnd() == 0 && animator.animatedValue != scrollY) animator.cancel()
}

/** Where JavaScript is scrolling the list to, if it is. */
private fun ScrollView.smoothScrollTarget(): Int? {
  if ((this as? HasFlingAnimator)?.getFlingAnimator()?.isRunning != true) return null
  return (this as? HasScrollState)?.reactScrollViewScrollState?.finalAnimatedPositionScroll?.y
}

private fun ScrollView.toEnd() {
  // JavaScript may already be scrolling smoothly to an end that has since moved.
  (this as? HasFlingAnimator)?.getFlingAnimator()?.cancel()
  val left = fromEnd() ?: return
  if (left == 0 || scrollY + left < 0) return
  // The reader did not scroll, so the scrollbar stays away.
  val scrollbar = isVerticalScrollBarEnabled
  isVerticalScrollBarEnabled = false
  scrollBy(0, left)
  isVerticalScrollBarEnabled = scrollbar
  // A scroll on its own is drawn a frame later, but an offset of the content at once.
  invalidate()
}
