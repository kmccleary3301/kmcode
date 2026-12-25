package expo.modules.t3composereditor

import android.animation.ValueAnimator
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.RenderNode
import android.graphics.drawable.Drawable
import android.os.Build
import android.os.SystemClock
import android.text.Layout
import android.text.style.SuggestionSpan
import android.text.style.UnderlineSpan
import android.view.View
import android.view.ViewGroup
import android.view.animation.AnimationUtils
import android.widget.TextView
import androidx.annotation.RequiresApi
import java.lang.ref.WeakReference
import kotlin.math.abs
import kotlin.math.max

/**
 * Carries a sent message from the composer into its bubble, so the words travel instead of
 * vanishing in one place and appearing in another.
 *
 * JS arms the editor when it sends. The flight starts when the editor clears, or when the bubble
 * mounts if that comes first. It draws over the window and reads the bubble's real position every
 * frame, so the closing keyboard and the scrolling list move its target without moving it off course.
 */
internal object T3SendFlight {
  private class Armed(val editor: WeakReference<SelectionAwareEditText>, val sentAfter: Long) {
    val armedAt = SystemClock.uptimeMillis()
  }

  private var armed: Armed? = null
  private var flight: SendFlightDrawable? = null

  /** A flight eases the list itself. */
  val flying
    get() = flight != null

  /** The keyboard then moves the list a lot in each frame, which is no jump. */
  var keyboardMoves = false

  /** [sentAfter] is the clock time of the send; only bubbles created since then can take the text. */
  fun arm(editor: SelectionAwareEditText, sentAfter: Long) {
    armed = null
    if (
      Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
      !ValueAnimator.areAnimatorsEnabled() ||
      !editor.isHardwareAccelerated ||
      !editor.isShown ||
      editor.layout == null ||
      editor.text.isNullOrBlank()
    ) {
      return
    }
    armed = Armed(WeakReference(editor), sentAfter)
  }

  /** The send did not go through, so the draft stays where it is. */
  fun disarm(editor: SelectionAwareEditText) {
    if (armed?.editor?.get() === editor) armed = null
  }

  /** Call before the editor's text is replaced. */
  fun onClear(editor: SelectionAwareEditText) {
    val sent = takeArmed(editor) ?: return
    launch(editor, sent)
  }

  fun offer(bubble: T3MessageBubbleView) {
    val current = flight
    if (current != null && current.takes(bubble)) {
      current.offer(bubble)
      return
    }
    val waiting = armed ?: return
    if (bubble.sentAt < waiting.sentAfter) return
    val editor = waiting.editor.get() ?: return
    val sent = takeArmed(editor) ?: return
    if (!launch(editor, sent)) return
    // The draft clears a moment later. Until then the words must not show in both places.
    editor.concealText()
    flight?.offer(bubble)
  }

  fun withdraw(bubble: T3MessageBubbleView) {
    flight?.withdraw(bubble)
  }

  private fun takeArmed(editor: SelectionAwareEditText): Armed? {
    val sent = armed?.takeIf { it.editor.get() === editor } ?: return null
    armed = null
    return sent.takeIf { SystemClock.uptimeMillis() - it.armedAt < ARMED_MS }
  }

  private fun launch(editor: SelectionAwareEditText, sent: Armed): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || !editor.isAttachedToWindow) return false
    val root = editor.rootView as? ViewGroup ?: return false
    val layout = editor.layout ?: return false
    flight?.finish()
    flight =
      SendFlightDrawable(root, SentText(editor, layout, root), sent.sentAfter) { done ->
        if (flight === done) flight = null
      }.also { it.start() }
    editor.fadeHintIn()
    return true
  }

  private const val ARMED_MS = 1500L
}

/** The composer's text as it last looked, with where its first line starts in the window. */
@RequiresApi(Build.VERSION_CODES.Q)
private class SentText(
  private val editor: SelectionAwareEditText,
  layout: Layout,
  private val root: View
) {
  val node = RenderNode("sentText")
  val left: Float
  val top: Float

  /** The first glyph's origin inside [node]. */
  val originX: Float
  val baseline: Float
  val textWidth: Float
  val textHeight: Float
  val lineCount: Int

  /** A long draft shows its last lines, and its first one is out of sight above them. */
  val scrolled = editor.scrollY > 0
  val words: WordPlaces?

  init {
    // The marks the keyboard and the spelling checker leave are not part of the message.
    editor.text?.let { draft ->
      draft.getSpans(0, draft.length, SuggestionSpan::class.java).forEach(draft::removeSpan)
      draft.getSpans(0, draft.length, UnderlineSpan::class.java).forEach(draft::removeSpan)
    }
    words =
      if (scrolled) {
        null
      } else {
        WordPlaces(
          layout,
          (editor.totalPaddingLeft - editor.scrollX).toFloat(),
          editor.totalPaddingTop.toFloat()
        ).takeIf { it.usable }
      }
    val position = editor.positionIn(root)
    left = position[0]
    top = position[1]
    originX = editor.totalPaddingLeft - editor.scrollX + layout.getLineLeft(0)
    baseline = (editor.totalPaddingTop - editor.scrollY + layout.getLineBaseline(0)).toFloat()
    lineCount = layout.lineCount
    var widest = 0f
    for (line in 0 until minOf(lineCount, MEASURED_LINES)) {
      widest = max(widest, layout.getLineWidth(line))
    }
    textWidth = widest
    textHeight = minOf(layout.height, editor.height).toFloat()

    val cursorVisible = editor.isCursorVisible
    editor.isCursorVisible = false
    node.setPosition(0, 0, editor.width, editor.height)
    val canvas = node.beginRecording()
    canvas.translate(-editor.scrollX.toFloat(), -editor.scrollY.toFloat())
    editor.draw(canvas)
    node.endRecording()
    // Glyphs do not overlap, so opacity applies to each without an offscreen layer.
    node.setHasOverlappingRendering(false)
    editor.isCursorVisible = cursorVisible
  }

  /** Where the composer is now. It moves with the keyboard, and a bubble never lands under it. */
  fun composerTop(): Float =
    if (editor.isAttachedToWindow) editor.positionIn(root)[1] else root.height.toFloat()

  private companion object {
    const val MEASURED_LINES = 40
  }
}

@RequiresApi(Build.VERSION_CODES.Q)
private class SendFlightDrawable(
  private val root: ViewGroup,
  private val sent: SentText,
  private val sentAfter: Long,
  private val onFinished: (SendFlightDrawable) -> Unit
) : Drawable() {
  private val density = root.resources.displayMetrics.density
  private val content = RenderNode("sentBubble").apply { setHasOverlappingRendering(false) }

  /** The same content at an opacity of its own, for what the draft did not show. */
  private val arriving = RenderNode("sentBubbleArriving").apply { setHasOverlappingRendering(false) }

  /** And once more for words that went to another line, which wait for room there. */
  private val wrapped = RenderNode("sentBubbleWrapped").apply { setHasOverlappingRendering(false) }
  private val background = Paint(Paint.ANTI_ALIAS_FLAG)
  private val rect = RectF()
  private val outline = Path()
  private val startedAt = AnimationUtils.currentAnimationTimeMillis()
  private var bubble: T3MessageBubbleView? = null
  private var messageId: String? = null
  private var claimedAt = 0L
  private var orphanedAt = 0L

  /** Where the text starts and its baseline inside the bubble, once the bubble has laid out. */
  private var anchor: BubbleAnchor? = null
  private var anchoredText: Layout? = null
  private val start = RectF()

  /** How far the sent text's [SentText.node] sits below the top of the flying bubble. */
  private var inset = 0f
  private var sameText = false
  private var words: WordMatch? = null
  private var markup = emptyList<RectF>()
  private var finished = false

  private var list: ListEase? = null

  // A flight ends from its own frames. A window that closes, or draws nothing more, has none.
  private val timeUp = Runnable { finish() }
  private val windowClosed =
    object : View.OnAttachStateChangeListener {
      override fun onViewAttachedToWindow(view: View) = Unit

      override fun onViewDetachedFromWindow(view: View) = finish()
    }

  fun start() {
    setBounds(0, 0, root.width, root.height)
    root.overlay.add(this)
    root.addOnAttachStateChangeListener(windowClosed)
    root.postDelayed(timeUp, TIME_UP_MS)
  }

  fun takes(candidate: T3MessageBubbleView): Boolean {
    val claimed = messageId
    return if (claimed == null) candidate.sentAt >= sentAfter else candidate.messageId == claimed
  }

  fun offer(candidate: T3MessageBubbleView) {
    if (!takes(candidate) || candidate === bubble || finished) return
    bubble?.setCarried(false)
    bubble = candidate
    messageId = candidate.messageId
    orphanedAt = 0L
    if (!candidate.absorbs) {
      candidate.setCarried(true)
      if (list == null) list = ListEase.around(candidate, root)
    }
    invalidateSelf()
  }

  fun withdraw(candidate: T3MessageBubbleView) {
    if (candidate !== bubble) return
    candidate.setCarried(false)
    bubble = null
    orphanedAt = AnimationUtils.currentAnimationTimeMillis()
  }

  fun finish() {
    if (finished) return
    finished = true
    bubble?.setCarried(false)
    bubble = null
    list?.release()
    root.removeCallbacks(timeUp)
    root.removeOnAttachStateChangeListener(windowClosed)
    root.overlay.remove(this)
    onFinished(this)
  }

  override fun draw(canvas: Canvas) {
    if (finished || !canvas.isHardwareAccelerated) return
    val now = AnimationUtils.currentAnimationTimeMillis()
    val target = bubble
    list?.step(now, T3SendFlight.keyboardMoves)
    val position = target?.takeIf { it.width > 0 && it.height > 0 }?.positionIn(root)
    val running =
      if (target != null && position != null && ready(target, position, now)) {
        if (target.absorbs) drawAbsorbed(canvas, target, position, now)
        else drawFlight(canvas, target, position, now)
      } else {
        drawWaiting(canvas, now)
      }
    // Removing the overlay, or revealing the bubble, has to wait until this frame is drawn.
    root.postOnAnimation { if (running) invalidateSelf() else finish() }
  }

  /** The list parks a row far away until it has measured it, and its text comes a frame later. */
  private fun ready(target: T3MessageBubbleView, position: FloatArray, now: Long) =
    abs(position[1]) < root.height * 2 &&
      (claimedAt != 0L ||
        target.absorbs ||
        now - startedAt > TEXT_WAIT_MS ||
        firstText(target) != null)

  /** Until the row mounts the words stay put. If none comes, as for a queued message, they fade. */
  private fun drawWaiting(canvas: Canvas, now: Long): Boolean {
    if (claimedAt != 0L) return orphanedAt == 0L || now - orphanedAt < ORPHAN_MS
    val fade = progress(now - startedAt - WAIT_MS, FADE_MS)
    sent.node.alpha = 1f - fade
    drawAt(canvas, sent.node, sent.left, sent.top - fade * FADE_RISE_DP * density)
    return fade < 1f
  }

  /** A queued message has no bubble yet. Its text shrinks into the queue's button instead. */
  private fun drawAbsorbed(
    canvas: Canvas,
    target: T3MessageBubbleView,
    position: FloatArray,
    now: Long
  ): Boolean {
    if (claimedAt == 0L) claimedAt = now
    val elapsed = now - claimedAt
    val travel = settle((elapsed * ABSORB_PACE).toLong())
    val fromX = sent.left + sent.originX + sent.textWidth / 2
    val fromY = sent.top + sent.node.height / 2f
    val dx = (position[0] + target.width / 2f - fromX) * travel
    val dy = (position[1] + target.height / 2f - fromY) * travel
    val scale = lerp(1f, minOf(ABSORBED_SCALE, target.width / sent.textWidth), travel)
    sent.node.alpha = 1f - progress(elapsed - ABSORB_DELAY_MS, ABSORB_MS)
    val checkpoint = canvas.save()
    // The words go behind the button, not over its label.
    rect.set(0f, 0f, target.width.toFloat(), target.height.toFloat())
    rect.offset(position[0], position[1])
    val radius = minOf(target.cornerRadius, rect.height() / 2)
    outline.rewind()
    outline.addRoundRect(rect, radius, radius, Path.Direction.CW)
    canvas.clipOutPath(outline)
    canvas.translate(dx, dy)
    canvas.scale(scale, scale, fromX, fromY)
    drawAt(canvas, sent.node, sent.left, sent.top)
    canvas.restoreToCount(checkpoint)
    return elapsed < ABSORB_DELAY_MS + ABSORB_MS
  }

  private fun drawFlight(
    canvas: Canvas,
    target: T3MessageBubbleView,
    position: FloatArray,
    now: Long
  ): Boolean {
    if (claimedAt == 0L) claimedAt = now
    val elapsed = now - claimedAt
    val anchor = anchorIn(target, elapsed)
    val lowest = sent.composerTop() - target.height
    val top = minOf(position[1], lowest)
    val travel = settle(elapsed)
    rect.set(
      lerp(start.left, position[0], travel),
      lerp(start.top, top, travel),
      lerp(start.right, position[0] + target.width, travel),
      lerp(start.bottom, top + target.height, travel)
    )
    // A message sent while reading further up lands out of sight, so it fades over the composer.
    val visible = if (position[1] <= lowest) 1f else 1f - progress(elapsed - SETTLE_MS, FADE_MS)

    background.color = target.bubbleColor
    background.alpha = (background.alpha * progress(elapsed, TINT_MS) * visible).toInt()
    val radius = minOf(target.cornerRadius, rect.height() / 2)
    canvas.drawRoundRect(rect, radius, radius, background)

    outline.rewind()
    outline.addRoundRect(rect, radius, radius, Path.Direction.CW)
    val checkpoint = canvas.save()
    canvas.clipPath(outline)
    content.setPosition(0, 0, target.width, target.height)
    target.drawContent(content.beginRecording())
    content.endRecording()
    content.alpha = visible
    val match = words
    val draftX = anchor.originX - sent.originX
    if (sameText) {
      drawAt(canvas, content, rect.left, rect.top)
    } else if (match != null) {
      canvas.translate(rect.left, rect.top)
      drawWords(canvas, match, draftX, elapsed)
    } else {
      sent.node.alpha = 1f - progress(elapsed, SWAP_MS)
      drawAt(canvas, sent.node, rect.left + draftX, rect.top + inset)
      content.alpha *= progress(elapsed - SWAP_DELAY_MS, SWAP_MS)
      drawAt(canvas, content, rect.left, rect.top)
    }
    canvas.restoreToCount(checkpoint)
    return elapsed < SETTLE_MS || (visible > 0f && !settled(position[1] <= lowest, now, elapsed))
  }

  /**
   * The bubble sets the words its own way: without the markup, and with its own line breaks. Each
   * word goes from its place in the draft to its place in the bubble, so none is there twice. Bold
   * or code is wider or narrower there, so both forms take the same room while one replaces the
   * other. A word that wraps would cross the others on its way, so it leaves here and comes back
   * there.
   */
  private fun drawWords(canvas: Canvas, match: WordMatch, draftX: Float, elapsed: Long) {
    val moved = settle((elapsed * REFLOW_PACE).toLong())
    val swapped = progress(elapsed, REFLOW_FADE_MS)
    recordContent(arriving, swapped)
    recordContent(wrapped, progress(elapsed - WRAP_DELAY_MS, WRAP_MS))
    if (match.addsMore) {
      val checkpoint = canvas.save()
      for (words in match.shared) canvas.clipOutRect(words.to)
      canvas.drawRenderNode(arriving)
      canvas.restoreToCount(checkpoint)
    }
    sent.node.alpha = 1f - swapped
    for (place in markup) drawPart(canvas, sent.node, place, draftX, inset)
    for (words in match.shared) {
      if (abs(draftX + words.from.left - words.to.left) > WRAP_DP * density) {
        drawPart(canvas, sent.node, words.from, draftX, inset)
        drawPart(canvas, wrapped, words.to, 0f, 0f)
        continue
      }
      val x = lerp(draftX + words.from.left, words.to.left, moved)
      val y = lerp(inset + words.fromBaseline, words.toBaseline, moved)
      val drawnX = x - words.to.left
      val drawnY = y - words.toBaseline
      if (words.alike) {
        drawPart(canvas, content, words.to, drawnX, drawnY)
        continue
      }
      val width = lerp(words.from.width(), words.to.width(), moved)
      val draftWidth = width / words.from.width()
      drawPart(canvas, sent.node, words.from, x - words.from.left, y - words.fromBaseline, draftWidth)
      drawPart(canvas, arriving, words.to, drawnX, drawnY, width / words.to.width())
    }
  }

  private fun recordContent(node: RenderNode, alpha: Float) {
    node.setPosition(0, 0, content.width, content.height)
    node.beginRecording().drawRenderNode(content)
    node.endRecording()
    node.alpha = alpha
  }

  private fun drawPart(
    canvas: Canvas,
    node: RenderNode,
    part: RectF,
    x: Float,
    y: Float,
    widthScale: Float = 1f
  ) {
    if (node.alpha <= 0f) return
    val checkpoint = canvas.save()
    canvas.translate(x, y)
    if (widthScale != 1f) canvas.scale(widthScale, 1f, part.left, 0f)
    canvas.clipRect(part)
    canvas.drawRenderNode(node)
    canvas.restoreToCount(checkpoint)
  }

  private fun settled(landed: Boolean, now: Long, elapsed: Long) =
    elapsed > LIMIT_MS || (landed && list?.settled(now) != false)

  /** A new row can lay its text out twice, so the first frames take the later layout. */
  private fun anchorIn(target: T3MessageBubbleView, elapsed: Long): BubbleAnchor {
    val known = anchor
    if (known != null && elapsed > SWAP_MS) return known
    val layout = firstText(target)?.layout
    if (known != null && layout === anchoredText) return known
    anchoredText = layout
    return target.anchor().also { begin(target, it) }
  }

  private fun begin(target: T3MessageBubbleView, at: BubbleAnchor) {
    anchor = at
    // When both set the words the same way the bubble's own text can fly from the first frame.
    sameText =
      !sent.scrolled &&
        at.lineCount == sent.lineCount &&
        abs(at.textWidth - sent.textWidth) < SAME_TEXT_DP * density
    words =
      sent.words?.takeIf { !sameText }?.let { draft -> WordMatch(draft).also { match(target, it) } }
    markup = words?.leftover().orEmpty()
    inset = if (sent.scrolled) at.textTop else at.baseline - sent.baseline
    val left = sent.left + sent.originX - at.originX
    val top = sent.top - inset
    if (sameText) {
      start.set(left, top, left + target.width, top + target.height)
    } else {
      start.set(
        left,
        top,
        left + sent.textWidth + at.originX * 2,
        top + sent.textHeight + at.textTop * 2
      )
    }
  }

  private fun match(view: View, match: WordMatch) {
    if (view is ViewGroup) {
      for (index in 0 until view.childCount) match(view.getChildAt(index), match)
      return
    }
    val layout = (view as? TextView)?.layout
    if (layout == null) {
      match.showsMore()
      return
    }
    val position = view.positionIn(bubble ?: return)
    match.add(
      WordPlaces(
        layout,
        position[0] + view.totalPaddingLeft,
        position[1] + view.totalPaddingTop
      )
    )
  }

  private fun drawAt(canvas: Canvas, node: RenderNode, x: Float, y: Float) {
    if (node.alpha <= 0f) return
    val checkpoint = canvas.save()
    canvas.translate(x, y)
    canvas.drawRenderNode(node)
    canvas.restoreToCount(checkpoint)
  }

  private fun progress(elapsed: Long, duration: Long): Float {
    val linear = (elapsed.toFloat() / duration).coerceIn(0f, 1f)
    return linear * linear * (3f - 2f * linear)
  }

  private fun lerp(from: Float, to: Float, amount: Float) = from + (to - from) * amount

  override fun setAlpha(alpha: Int) = Unit

  override fun setColorFilter(colorFilter: ColorFilter?) = Unit

  @Deprecated("Deprecated in Java")
  override fun getOpacity(): Int = PixelFormat.TRANSLUCENT

  private companion object {
    const val LIMIT_MS = 1200L
    const val TIME_UP_MS = 2500L
    const val TINT_MS = 110L
    const val SWAP_MS = 130L
    const val SWAP_DELAY_MS = 30L
    const val REFLOW_PACE = 1.8f
    const val REFLOW_FADE_MS = 70L
    const val WRAP_DP = 48f
    const val WRAP_DELAY_MS = 90L
    const val WRAP_MS = 120L
    const val TEXT_WAIT_MS = 120L
    const val WAIT_MS = 240L
    const val FADE_MS = 140L
    const val FADE_RISE_DP = 6f
    const val ORPHAN_MS = 120L
    const val ABSORB_PACE = 1.7f
    const val ABSORB_DELAY_MS = 45L
    const val ABSORB_MS = 90L
    const val ABSORBED_SCALE = 0.7f
    const val SAME_TEXT_DP = 3f
  }
}

internal class BubbleAnchor(
  val originX: Float,
  val baseline: Float,
  val textTop: Float,
  val textWidth: Float,
  val lineCount: Int
)

/** The first line of text inside a bubble, or its padding when it holds none. */
internal fun T3MessageBubbleView.anchor(): BubbleAnchor {
  val text = firstText(this)
  val layout = text?.layout
  if (text == null || layout == null) {
    return BubbleAnchor(0f, height / 2f, 0f, width.toFloat(), 0)
  }
  val position = text.positionIn(this)
  var widest = 0f
  for (line in 0 until layout.lineCount) widest = max(widest, layout.getLineWidth(line))
  return BubbleAnchor(
    originX = position[0] + text.totalPaddingLeft + layout.getLineLeft(0),
    baseline = position[1] + text.totalPaddingTop + layout.getLineBaseline(0),
    textTop = position[1] + text.totalPaddingTop,
    textWidth = widest,
    lineCount = layout.lineCount
  )
}

private fun firstText(view: View): TextView? {
  if (view is TextView) return view.takeIf { it.layout != null && !it.text.isNullOrBlank() }
  if (view !is ViewGroup) return null
  for (index in 0 until view.childCount) {
    firstText(view.getChildAt(index))?.let { return it }
  }
  return null
}
