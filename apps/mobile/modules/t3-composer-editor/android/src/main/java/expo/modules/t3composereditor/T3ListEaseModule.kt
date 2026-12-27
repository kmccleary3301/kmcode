package expo.modules.t3composereditor

import android.animation.ValueAnimator
import android.content.Context
import android.os.Build
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.animation.AnimationUtils
import android.widget.ScrollView
import androidx.core.view.ViewCompat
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

/** The native scroll offset always points at the measured end while following.
 * Flights and streaming can ease the paint, but neither changes that origin. */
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
  private val keyboard = KeyboardFollow { list?.takeIf { following && !reading && !pinned && flights.isEmpty() } }

  init {
    ViewCompat.setWindowInsetsAnimationCallback(this, keyboard)
  }

  private var watchedUntil = 0L
  private var list: ScrollView? = null
  private var held: HeldBlock? = null
  private var disclosure: Disclosure? = null
  private var observed: ViewTreeObserver? = null
  private val beforeDraw = ViewTreeObserver.OnPreDrawListener {
    // A cold feed is transparent until the tail has landed, so dispatchDraw may be skipped.
    if (list?.isAttachedToWindow != true) follow(firstScrollView(this))
    step()
    true
  }

  private fun follow(next: ScrollView?) {
    endFlights()
    disclosure = null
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
    val glide = animate && glides()
    if (!glide) endFlights()
    if (!queue) {
      disclosure = null
      reading = false
      dragging = false
      val distance = maxOf(0, list.fromEnd() ?: 0)
      cut = historyCut(distance, list.height - list.paddingBottom - list.paddingTop, resources.displayMetrics.density)
    }
    val from = if (flights.isEmpty()) content.translationY else 0f
    spaceEase.reset()
    held?.release()
    held = null
    watchedUntil = 0L
    flights.add(T3SendFlight(id, surface, composer, content, queue, kind == "promote", glide,
      promise, from) { endFlights() })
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
    val send = flights.lastOrNull { !it.queue }
    if (cut != 0 && send != null && !send.hasDestination()) return
    val follow = send != null || (!reading && following)
    if (follow) list.toEnd()
    rows.note(content, list.scrollY)
    val jump = (if (cut == 0) spaceEase.visibleJump(content) else 0) + rows.scrolled - cut
    cut = 0
    if (follow) (send ?: flights.last()).displacement += jump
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
    // The history cut has already been subtracted. Even a local insertion can
    // be taller than the old viewport while the thumbnail strip collapses.
    // Dropping that displacement would reveal only the hidden destination.
    content.translationY = offset
    if (flights.isNotEmpty()) postInvalidateOnAnimation() else postInvalidate()
  }

  fun setCue(value: String?) {
    val changed = value != cue && value != null && cue != null
    if (value == null) {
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
    spaceEase.takeOver(list)
    watchedUntil = 0L
    val prior = disclosure?.takeIf { it.key == key && it.row === row && it.opening != opening }
    disclosure = Disclosure(key, opening, list, row, top, prior)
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
    if (flights.isNotEmpty()) {
      stepFlights(list, content, now)
      return
    }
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
    val anchor = if (glide) spaceEase.visibleJump(content) else null
    val density = resources.displayMetrics.density
    if (rowEase.step(list.height, density, now, watching, anchor)) moving = true
    if (anchor != null) {
      if (spaceEase.step(content, density, anchor)) moving = true
    } else if (held == null) {
      spaceEase.reset(content)
      if (follow && keyboard.running) keyboard.step(list, content)
    }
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
    super.onDetachedFromWindow()
  }

  private companion object {
    /** The card is measured, and the list told about it, some frames after it mounts. */
    const val JUMP_WAIT_MS = 600L
    const val AT_END_PX = 2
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
  previous: Disclosure?
) {
  private val height = list.getChildAt(0).height
  private val rowHeight = row.height
  private val top = row.positionIn(list)[1].roundToInt()
  private val cap = maxOf(0, top - inset)
  private val room = list.height - list.paddingBottom - top - rowHeight
  // A reversal restores the opener's screen position even if measurements
  // further up the virtual list changed its absolute scroll offset.
  private val restore = previous?.top
  private var began: Long? = null
  private var finished = false

  fun attached(list: ScrollView) = row.isAttachedToWindow && row.inside(list)

  fun step(list: ScrollView, now: Long, animate: Boolean): Boolean {
    if (finished) return false
    val growth = maxOf(row.height - rowHeight, list.getChildAt(0).height - height)
    if (began == null) {
      if (row.height == rowHeight && list.getChildAt(0).height == height) return false
      began = now
    }
    val elapsed = now - (began ?: now)
    finished = elapsed >= 270 || !animate
    val target = restore ?: if (opening) top - (growth - room).coerceIn(0, cap) else top
    val progress = if (!animate || (opening && restore != null)) 1f else travel(elapsed, 270)
    val visible = row.positionIn(list)[1].roundToInt()
    val destination = top + ((target - top) * progress).roundToInt()
    val limit = maxOf(0, list.scrollY + (list.fromEnd() ?: 0))
    list.scrollTo(0, (list.scrollY + visible - destination).coerceIn(0, limit))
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
