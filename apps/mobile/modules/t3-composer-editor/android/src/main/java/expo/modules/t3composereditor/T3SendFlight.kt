package expo.modules.t3composereditor

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.RenderNode
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.os.Build
import android.text.Layout
import android.text.style.SuggestionSpan
import android.text.style.UnderlineSpan
import android.view.View
import android.view.ViewGroup
import android.view.animation.PathInterpolator
import android.widget.ScrollView
import android.widget.TextView
import androidx.annotation.RequiresApi
import com.facebook.react.uimanager.util.ReactFindViewUtil
import expo.modules.kotlin.Promise
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

internal const val SEND_MS = 240L
private val move = PathInterpolator(.65f, 0f, .35f, 1f)
private val enter = PathInterpolator(.23f, 1f, .32f, 1f)

internal fun travel(ms: Long, duration: Long = SEND_MS) =
  move.getInterpolation((ms.toFloat() / duration).coerceIn(0f, 1f))

private fun ink(ms: Long, duration: Long = 150L) =
  enter.getInterpolation((ms.toFloat() / duration).coerceIn(0f, 1f))

// Incompatible line layouts can occupy the same pixels. Exchange them in two
// distinct passes. Matched words have their own continuous path.
internal fun outgoingInk(ms: Long) = 1f - ink(ms - 90, 45)
internal fun incomingInk(ms: Long) = ink(ms - 135, 45)

private fun lerp(from: Float, to: Float, amount: Float) = from + (to - from) * amount

internal fun historyCut(distance: Int, viewport: Int, density: Float): Int =
  if (distance > minOf((240 * density).toInt(), viewport / 2)) distance else 0

internal fun View.inside(parent: View): Boolean {
  var current: View? = this
  while (current != null) {
    if (current === parent) return true
    current = current.parent as? View
  }
  return false
}

private fun View.box(root: View, shift: Float = 0f): RectF {
  val p = positionIn(root)
  return RectF(p[0], p[1] - shift, p[0] + width, p[1] + height - shift)
}

private fun between(from: RectF, to: RectF, x: Float, y: Float) = RectF(
  lerp(from.left, to.left, x), lerp(from.top, to.top, y),
  lerp(from.right, to.right, x), lerp(from.bottom, to.bottom, y)
)

// A display list holds a reference to a mutable Glide bitmap. Once the editor unmounts,
// Glide can fill it with a different image. Own at most 1 MiB per mutable thumbnail.
internal fun stableThumbnail(bitmap: Bitmap): Bitmap {
  if (!bitmap.isMutable) return bitmap
  val scale = minOf(1f, 512f / max(bitmap.width, bitmap.height))
  val width = max(1, (bitmap.width * scale).roundToInt())
  val height = max(1, (bitmap.height * scale).roundToInt())
  val copy = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
  Canvas(copy).drawBitmap(bitmap, null, RectF(0f, 0f, width.toFloat(), height.toFloat()), Paint(Paint.FILTER_BITMAP_FLAG))
  return copy
}

// Record the oriented drawable, before ImageView crops it and before Glide clears the source.
// The retained node is also the destination's first paint if its replacement has not decoded.
@RequiresApi(Build.VERSION_CODES.Q)
internal class PicturePixels private constructor(private val node: RenderNode) {
  fun draw(canvas: Canvas, rect: RectF) {
    val scale = max(rect.width() / node.width, rect.height() / node.height)
    val save = canvas.save()
    canvas.clipRect(rect)
    canvas.translate(rect.centerX() - node.width * scale / 2, rect.centerY() - node.height * scale / 2)
    canvas.scale(scale, scale)
    canvas.drawRenderNode(node)
    canvas.restoreToCount(save)
  }

  companion object {
    // Reconciliation can replace the entire pending cell, even after landing. Keep the same
    // decoded pixels for that first draw, bounded in both time and number of thumbnails.
    private val recent = linkedMapOf<Pair<String, Int>, PicturePixels>()

    fun hold(root: View, id: String, index: Int, pixels: PicturePixels) {
      val key = id to index
      recent[key] = pixels
      if (recent.size > 8) recent.remove(recent.keys.first())
      root.handler?.postDelayed({ recent.remove(key, pixels) }, 3000L)
    }

    fun forTile(id: String, index: Int) = recent[id to index]

    fun capture(tile: T3MessageBubbleView): PicturePixels? {
      // A promotion can reuse the exact pixels the queued card has been showing.
      tile.retained?.let { return it }
      val drawable = tile.image()?.drawable ?: return null
      val image = if (drawable is BitmapDrawable && drawable.bitmap.isMutable) {
        BitmapDrawable(tile.resources, stableThumbnail(drawable.bitmap))
      } else drawable
      val width = image.intrinsicWidth
      val height = image.intrinsicHeight
      if (width <= 0 || height <= 0) return tile.retained
      val node = RenderNode("sentPicture")
      node.setPosition(0, 0, width, height)
      val before = image.copyBounds()
      try {
        image.setBounds(0, 0, width, height)
        image.draw(node.beginRecording())
      } finally {
        image.bounds = before
        node.endRecording()
      }
      return PicturePixels(node)
    }
  }
}

private val T3MessageBubbleView.queueRow: ViewGroup?
  get() = parent?.parent as? ViewGroup

private class Picture(val from: RectF, val radius: Float, val pixels: PicturePixels)

/** All coordinates are relative to the list. The marker sits above the
 * composer, remaining queue cards, status strip and final gap. Its movement
 * with the keyboard belongs to both endpoints, never to the insertion. */
internal class SendDestination(
  private val list: ScrollView,
  private val content: ViewGroup,
  private val composer: View,
  private val edge: View?,
  rows: Rows,
  distance: Int,
  cut: Int
) {
  private fun bottom() = composer.positionIn(list)[1] + composer.height
  private val origin = bottom()
  private val start = list.height - list.paddingBottom + distance - cut + content.translationY
  // Pin the keyed child, not its reusable LegendList positioner.
  val remote = cut != 0
  private val anchors = if (remote) emptyList() else rows.views.mapNotNull { container ->
    val row = (container as? ViewGroup)?.getChildAt(0) ?: return@mapNotNull null
    val y = row.positionIn(list)[1]
    if (y + row.height > 0 && y < list.height - list.paddingBottom) row to y else null
  }

  fun correction(follow: Boolean, moving: Boolean = false): Float =
    if (follow) edge.endCorrection(list, content, moving) else 0f

  fun remaining(rows: Rows, bubble: View?, correction: Float): Float {
    val lift = bottom() - origin
    val anchor = anchors.lastOrNull { it.first.isAttachedToWindow && it.first.inside(content) }
    if (anchor != null) {
      return anchor.second + lift - (anchor.first.positionIn(list)[1] - content.translationY + correction)
    }
    // Remote history has no shared rows. Travel only the newly inserted
    // block, independent of all estimated sizes above the prompt.
    val row = bubble?.let { target -> rows.views.firstOrNull { target.inside(it) } }
    val top = if (row != null) rows[row].top - list.scrollY else content.bottom - list.scrollY
    return start + lift - top - correction
  }
}

@RequiresApi(Build.VERSION_CODES.Q)
internal class T3SendFlight(
  val id: String,
  private val root: ViewGroup,
  private val composer: View,
  private val content: ViewGroup,
  val queue: Boolean,
  val promote: Boolean,
  private val animated: Boolean,
  private val promise: Promise,
  private val timeout: () -> Unit
) : Drawable() {
  private val density = root.resources.displayMetrics.density
  private val widthAtLift = root.width
  private val direction = root.layoutDirection
  private val dash = dashPaint(density)
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val outline = Path()
  private val owner = composer.parent as? ViewGroup ?: root
  private val card = T3MessageBubbleView.attached.firstOrNull {
    promote && it.messageId == id && it.kind == "queue" && it.inside(owner)
  }
  private val editor = if (promote) null else composer.descendants().filterIsInstance<SelectionAwareEditText>().firstOrNull()
  private val sent = (card?.let { firstText(it) } ?: editor)?.let {
    if (it.text.isNullOrBlank() || it.layout == null || it.width <= 0) null
    else SentText(it, it.layout, root)
  }
  private val start = card?.box(root)
  private val action = card?.queueRow?.let { row ->
    row.getChildAt(1)?.takeIf { it.width > 0 && it.height > 0 }?.let { button ->
      val node = RenderNode("sendNow")
      node.setPosition(0, 0, button.width, button.height)
      button.draw(node.beginRecording())
      node.endRecording()
      node to button.box(root)
    }
  }
  private val cardColor = card?.bubbleColor ?: 0
  private val painter = SentWaitPainter(density)
  private val pictures = (card ?: composer).descendants().filterIsInstance<T3MessageBubbleView>()
    .filter { it.kind == if (promote) "tile" else "draft" }
    .map { tile -> PicturePixels.capture(tile)?.let { Picture(tile.box(root), tile.cornerRadius, it) } }
    .toList()
  // What stays in the composer's stack, and where it stood: the other queued messages and the
  // status strip above them. An empty strip stood nowhere, so what comes in it has nowhere to come from.
  private val survivors = T3MessageBubbleView.attached.filter {
    it.kind == "queue" && it !== card && it.inside(owner)
  }.mapNotNull { it.queueRow }.plus(
    listOfNotNull((ReactFindViewUtil.findView(owner, "status-strip") as? ViewGroup)?.takeIf { it.childCount > 0 })
  ).associateWith { it.positionIn(root)[1] }
  private val targets = mutableListOf<T3MessageBubbleView>()
  private var lift: Long? = null
  private var elapsed = 0L
  private var finished = false
  private var caption: T3MessageBubbleView? = null
  private var text: TextFlight? = null
  private var mask = 0f
  private var departure: ((Canvas) -> Unit)? = null
  private val overTime = Runnable { timeout() }
  // An earlier bubble rides the remaining displacement of any later insertions.
  var displacement = 0f
  var laterOffset = 0f
  val progress get() = if (animated) travel(elapsed) else 1f
  val lifted get() = lift != null
  private val horizontal get() = if (promote) progress else travel(elapsed, 150L)

  init {
    setBounds(0, 0, root.width, root.height)
    pictures.forEachIndexed { index, picture ->
      if (picture != null) PicturePixels.hold(root, id, index, picture.pixels)
    }
    if (animated || sent != null) root.overlay.add(this)
    root.postDelayed(overTime, 1500)
    if (editor != null && sent != null) {
      departure = { canvas ->
        val here = editor.positionIn(root)
        val save = canvas.save()
        canvas.translate(-here[0], -here[1])
        canvas.clipRect(here[0], max(mask, here[1]), here[0] + editor.width, here[1] + editor.height)
        drawCaption(canvas, false)
        canvas.restoreToCount(save)
      }
      editor.departure = departure
    }
  }

  // Far sends pin the end while history is still on screen. Only cut to the
  // new window once the real prompt has been laid out in that same list.
  fun destination() = T3MessageBubbleView.attached.firstOrNull {
    it.messageId == id && it.width > 0 && it.height > 0 && it.inside(content)
  }

  // A measured cell can still be inside a transparent initial layout.
  // The flight itself hides the target, so check only its ancestors.
  private fun canPresent(target: View): Boolean {
    var parent = target.parent as? View
    while (parent != null) {
      if (parent.visibility != View.VISIBLE || parent.alpha == 0f) return false
      if (parent === root) return true
      parent = parent.parent as? View
    }
    return false
  }

  // Called before the list draws. The real row and the drawable transfer ownership in this frame.
  fun step(now: Long, enabled: Boolean): Boolean {
    if (finished || !composer.isShown || !root.isShown || widthAtLift != root.width ||
      direction != root.layoutDirection || (animated && !enabled)) return false
    mask = composer.positionIn(root)[1]
    targets.removeAll { !it.isAttachedToWindow || it.messageId != id }
    for (target in T3MessageBubbleView.attached) {
      if (target.messageId != id || target in targets) continue
      if (queue) {
        if ((target.kind != "queue" && target.kind != "tile") || !target.inside(owner)) continue
      } else if ((target.kind != "text" && target.kind != "photo" &&
        (target.kind != "media" || pictures.none { it != null })) || !target.inside(content)) continue
      targets.add(target)
      if (target.kind == "text" || target.kind == "queue") {
        caption = target
        text = sent?.let { TextFlight(it, target, start) }
      } else if (target.kind != "media") {
        target.retained = pictures.getOrNull(target.ordinal)?.pixels
      }
      target.setCarried(true)
    }
    if (caption !in targets) caption = null
    if (lift == null) {
      val ready = targets.any { it.kind != "media" } && targets.all { it.width > 0 && it.height > 0 }
      if (ready && (sent == null || caption?.let { firstText(it) != null && canPresent(it) } == true)) {
        if (!animated || (sent == null && pictures.none { it != null })) return false
        lift = now
        if (editor?.text.isNullOrEmpty()) editor?.fadeHintIn()
      }
    }
    elapsed = now - (lift ?: now)
    if (elapsed >= SEND_MS) return false
    for ((view, from) in survivors) {
      if (!view.isAttachedToWindow) continue
      val delta = from - (view.positionIn(root)[1] - view.translationY)
      view.translationY = delta * (1f - progress)
    }
    if (queue) (caption?.queueRow?.getChildAt(1))?.transitionAlpha = 0f
    editor?.invalidate()
    invalidateSelf()
    return true
  }

  fun finish(landed: Boolean) {
    if (finished) return
    finished = true
    root.removeCallbacks(overTime)
    if (queue) (caption?.queueRow?.getChildAt(1))?.transitionAlpha = 1f
    for (target in targets) if (target.messageId == id) {
      target.setCarried(false)
      target.invalidate()
    }
    for (view in survivors.keys) view.translationY = 0f
    if (editor != null && editor.departure === departure) {
      editor.departure = null
      editor.invalidate()
    }
    root.overlay.remove(this)
    promise.resolve(landed && elapsed >= SEND_MS)
  }

  /** Muted by the time it lands, if its agent does not have it by then. */
  private fun mutedInk(wait: SentWait) = wait.part * ink(elapsed, SEND_MS)

  override fun draw(canvas: Canvas) {
    if (!canvas.isHardwareAccelerated || finished) return
    val wait = SentWait.of(id)
    val column = content.parent as? View ?: return
    val area = column.box(root)
    val save = canvas.save()
    canvas.clipRect(area.left, area.top, area.right, minOf(composer.positionIn(root)[1], area.bottom))
    if (action != null && elapsed < 90) {
      action.first.alpha = 1 - ink(elapsed, 90)
      drawAt(canvas, action.first, action.second.left, action.second.top)
    }
    drawCaption(canvas, true)
    // A collapsed composer uncovers its old thumbnail strip before the end cell mounts.
    // Paint the captured tiles at their original coordinates throughout this interval.
    pictures.forEachIndexed { index, picture ->
      if (picture != null && targets.none {
          (it.kind == "tile" || it.kind == "photo") && it.ordinal == index && it.width > 0 && it.height > 0
        }) {
        val clip = canvas.save()
        outline.rewind()
        outline.addRoundRect(picture.from, picture.radius, picture.radius, Path.Direction.CW)
        canvas.clipPath(outline)
        picture.pixels.draw(canvas, picture.from)
        canvas.restoreToCount(clip)
      }
    }
    for (tile in targets) {
      if (tile.kind != "tile" && tile.kind != "photo") continue
      val picture = pictures.getOrNull(tile.ordinal)
      val end = tile.box(root, if (queue) 0f else content.translationY - laterOffset)
      val rect = if (picture == null) end else between(picture.from, end, horizontal, progress)
      val radius = lerp(picture?.radius ?: tile.cornerRadius, tile.cornerRadius, progress)
      val clip = canvas.save()
      outline.rewind()
      outline.addRoundRect(rect, radius, radius, Path.Direction.CW)
      canvas.clipPath(outline)
      val draw = {
        if (picture != null) picture.pixels.draw(canvas, rect)
        else {
          canvas.translate(rect.left, rect.top)
          tile.drawContent(canvas)
        }
      }
      if (wait != null) painter.pictures(canvas, rect, wait, mutedInk(wait), draw) else draw()
      canvas.restoreToCount(clip)
    }
    canvas.restoreToCount(save)
  }

  private fun drawCaption(canvas: Canvas, shell: Boolean) {
    val target = caption
    if (target == null || lift == null || !target.isAttachedToWindow) {
      if (sent != null && (editor?.text?.isEmpty() == true || (promote && card?.isAttachedToWindow == false))) {
        drawAt(canvas, sent.node, sent.left, sent.top)
      }
      return
    }
    val end = target.box(root, if (queue) 0f else content.translationY - laterOffset)
    val from = text?.source() ?: start ?: end
    val rect = between(from, end, horizontal, progress)
    val radius = minOf(target.cornerRadius, rect.height() / 2)
    val wait = SentWait.of(id)
    if (shell) {
      if (wait != null) {
        painter.bubble(canvas, rect, radius, target.bubbleColor, wait, mutedInk(wait), ink(elapsed))
      } else if (!queue) {
        fill.color = target.bubbleColor
        fill.alpha = (fill.alpha * ink(elapsed)).toInt()
        canvas.drawRoundRect(rect, radius, radius, fill)
      }
      if (queue || promote) {
        dash.color = if (queue) target.bubbleColor else cardColor
        dash.alpha = (dash.alpha * if (queue) ink(elapsed) else 1f - ink(elapsed, 90)).toInt()
        canvas.drawRoundRect(rect, radius, radius, dash)
      }
    }
    val save = canvas.save()
    // The captured editor already has the original glyph clip. A shrinking
    // shell would crop its last lines before they have left the editor.
    if (sent?.scrolled != true || elapsed >= 135) {
      outline.rewind()
      outline.addRoundRect(rect, radius, radius, Path.Direction.CW)
      canvas.clipPath(outline)
    }
    val draw = { text?.draw(canvas, rect, elapsed, horizontal, progress, promote || queue) ?: Unit }
    // The words can still be outside the bubble's box while they leave the field.
    if (wait != null) painter.words(canvas, null, mutedInk(wait), draw) else draw()
    canvas.restoreToCount(save)
  }

  override fun setAlpha(alpha: Int) = Unit
  override fun setColorFilter(colorFilter: ColorFilter?) = Unit
  @Deprecated("Deprecated in Java")
  override fun getOpacity(): Int = PixelFormat.TRANSLUCENT
}

@RequiresApi(Build.VERSION_CODES.Q)
private fun drawAt(canvas: Canvas, node: RenderNode, x: Float, y: Float) {
  val save = canvas.save()
  canvas.translate(x, y)
  canvas.drawRenderNode(node)
  canvas.restoreToCount(save)
}

/** The composer's text as it last looked, with where its first line starts in the window. */
@RequiresApi(Build.VERSION_CODES.Q)
private class SentText(
  editor: TextView,
  layout: Layout,
  root: View
) {
  val color = editor.currentTextColor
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
    // Ignore marks from the keyboard and spell checker.
    (editor as? SelectionAwareEditText)?.text?.let { draft ->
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
    if (cursorVisible) editor.isCursorVisible = false
    node.setPosition(0, 0, editor.width, editor.height)
    val canvas = node.beginRecording()
    canvas.translate(-editor.scrollX.toFloat(), -editor.scrollY.toFloat())
    editor.draw(canvas)
    node.endRecording()
    // Glyphs do not overlap, so opacity applies to each without an offscreen layer.
    node.setHasOverlappingRendering(false)
    if (cursorVisible) editor.isCursorVisible = true
  }

  private companion object {
    const val MEASURED_LINES = 40
  }
}

@RequiresApi(Build.VERSION_CODES.Q)
private class TextFlight(
  private val sent: SentText,
  private val target: T3MessageBubbleView,
  private val card: RectF?
) {
  private val density = target.resources.displayMetrics.density
  private val content = RenderNode("sentBubble").apply { setHasOverlappingRendering(false) }
  private val arriving = RenderNode("sentBubbleArriving").apply { setHasOverlappingRendering(false) }
  private val tint = Paint(Paint.ANTI_ALIAS_FLAG)
  private var anchor: BubbleAnchor? = null
  private var anchoredText: Layout? = null
  private val start = RectF()
  private var inset = 0f
  private var sameText = false
  private var words: WordMatch? = null
  private var markup = emptyList<RectF>()

  fun source(): RectF {
    val layout = firstText(target)?.layout
    if (anchor == null || anchoredText !== layout) {
      anchoredText = layout
      begin(target, target.anchor())
    }
    return start
  }

  fun draw(canvas: Canvas, rect: RectF, elapsed: Long, x: Float, y: Float, colorChange: Boolean) {
    val at = anchor ?: return
    val save = canvas.save()
    canvas.translate(rect.left, rect.top)
    content.alpha = 1f
    content.setPosition(0, 0, target.width, target.height)
    target.drawContent(content.beginRecording())
    content.endRecording()
    val text = firstText(target)
    if (colorChange && text != null && elapsed < 150L) {
      val color = android.animation.ArgbEvaluator().evaluate(ink(elapsed), sent.color, text.currentTextColor) as Int
      tint.colorFilter = android.graphics.PorterDuffColorFilter(color, android.graphics.PorterDuff.Mode.SRC_IN)
      content.setUseCompositingLayer(true, tint)
    } else {
      content.setUseCompositingLayer(false, null)
    }
    val draftX = sent.left - start.left
    val match = words
    if (sameText) {
      drawAt(canvas, content,
        lerp(draftX + sent.originX - at.originX, 0f, x),
        lerp(inset + sent.baseline - at.baseline, 0f, y))
    } else if (match != null && match.shared.isNotEmpty()) {
      drawWords(canvas, match, draftX, elapsed, x, y)
    } else {
      sent.node.alpha = outgoingInk(elapsed)
      drawAt(canvas, sent.node, draftX, inset)
      content.alpha = incomingInk(elapsed)
      drawAt(canvas, content, 0f, 0f)
    }
    canvas.restoreToCount(save)
  }

  private fun drawWords(canvas: Canvas, match: WordMatch, draftX: Float, elapsed: Long, horizontal: Float, vertical: Float) {
    recordContent(arriving, incomingInk(elapsed))
    if (match.addsMore) {
      val checkpoint = canvas.save()
      for (words in match.shared) canvas.clipOutRect(words.to)
      canvas.drawRenderNode(arriving)
      canvas.restoreToCount(checkpoint)
    }
    sent.node.alpha = outgoingInk(elapsed)
    for (place in markup) drawPart(canvas, sent.node, place, draftX, inset)
    for (words in match.shared) {
      if (abs(draftX + words.from.left - words.to.left) > WRAP_DP * density) {
        drawPart(canvas, sent.node, words.from, draftX, inset)
        drawPart(canvas, arriving, words.to, 0f, 0f)
        continue
      }
      val x = lerp(draftX + words.from.left, words.to.left, horizontal)
      val y = lerp(inset + words.fromBaseline, words.toBaseline, vertical)
      val drawnX = x - words.to.left
      val drawnY = y - words.toBaseline
      // Identical words keep one set of glyphs, even when the editor
      // used a slightly larger font. Swapping their opacity loses a frame.
      drawPart(canvas, content, words.to, drawnX, drawnY)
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
    y: Float
  ) {
    if (node.alpha <= 0f) return
    val checkpoint = canvas.save()
    canvas.translate(x, y)
    canvas.clipRect(part)
    canvas.drawRenderNode(node)
    canvas.restoreToCount(checkpoint)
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
    if (card != null) {
      start.set(card)
      inset = sent.top - card.top
    } else if (sameText) {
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
    val position = view.positionIn(target)
    match.add(
      WordPlaces(
        layout,
        position[0] + view.totalPaddingLeft,
        position[1] + view.totalPaddingTop
      )
    )
  }

  private companion object {
    const val SAME_TEXT_DP = 3f
    const val WRAP_DP = 48f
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
