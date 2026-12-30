package expo.modules.t3composereditor

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.RectF
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView

class T3MessageBubbleModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3MessageBubble")
    View(T3MessageBubbleView::class) {
      Prop("bubbleColor") { view: T3MessageBubbleView, value: Int -> view.setBubbleColor(value) }
      Prop("cornerRadius") { view: T3MessageBubbleView, value: Float -> view.setCornerRadius(value) }
      Prop("messageId") { view: T3MessageBubbleView, value: String -> view.nextMessageId = value }
      Prop("kind") { view: T3MessageBubbleView, value: String -> view.nextKind = value }
      Prop("ordinal") { view: T3MessageBubbleView, value: Int -> view.nextOrdinal = value }
      Prop("waiting") { view: T3MessageBubbleView, value: Boolean -> view.nextWaiting = value }
      OnViewDidUpdateProps { view: T3MessageBubbleView -> view.applyMessage() }
    }
  }
}

internal fun View.descendants(): Sequence<View> = sequence {
  yield(this@descendants)
  if (this@descendants is ViewGroup) {
    for (index in 0 until childCount) yieldAll(getChildAt(index).descendants())
  }
}

internal fun dashPaint(density: Float) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
  style = Paint.Style.STROKE
  strokeWidth = density
  pathEffect = DashPathEffect(floatArrayOf(4 * density, 3 * density), 0f)
}

class T3MessageBubbleView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.TRANSPARENT }
  private val dash by lazy { dashPaint(resources.displayMetrics.density) }
  var cornerRadius = 0f
    private set
  val bubbleColor: Int get() = paint.color
  var messageId = ""
    private set
  var kind = "text"
    private set
  var ordinal = 0
    private set
  internal var nextMessageId = ""
  internal var nextKind = "text"
  internal var nextOrdinal = 0
  internal var nextWaiting = false
  internal var retained: PicturePixels? = null
  private val painter by lazy { SentWaitPainter(resources.displayMetrics.density) }
  private val box = RectF()

  /** A sent message's bubble, group of pictures or file cards. A picture inside one follows it. */
  private val wait get() = if (kind in SENT) SentWait.of(messageId) else null

  /** A send is painting it on its way here. */
  internal var carried = false
    private set

  init {
    setWillNotDraw(false)
  }

  fun setBubbleColor(color: Int) {
    paint.color = color
    invalidate()
  }

  fun setCornerRadius(radius: Float) {
    cornerRadius = radius * resources.displayMetrics.density
    invalidate()
  }

  fun applyMessage() {
    if (nextKind in SENT) {
      SentWait.set(nextMessageId, nextWaiting)
      invalidate()
    }
    if (nextMessageId == messageId && nextKind == kind && nextOrdinal == ordinal) return
    release()
    messageId = nextMessageId
    kind = nextKind
    ordinal = nextOrdinal
    if (isAttachedToWindow) attached.add(this)
    invalidate()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    attached.add(this)
  }

  private fun release() {
    attached.remove(this)
    retained = null
    setCarried(false)
  }

  override fun onDetachedFromWindow() {
    release()
    super.onDetachedFromWindow()
  }

  internal fun setCarried(carried: Boolean) {
    this.carried = carried
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) transitionAlpha = if (carried) 0f else 1f
  }

  internal fun image() = descendants().filterIsInstance<ImageView>()
    .firstOrNull { it.visibility == View.VISIBLE && it.width > 0 && it.height > 0 && it.drawable != null && it.alpha > 0 }

  internal fun drawContent(canvas: Canvas) = super.dispatchDraw(canvas)

  override fun dispatchDraw(canvas: Canvas) {
    val wait = wait ?: return drawKind(canvas)
    val part = wait.part
    box.set(0f, 0f, width.toFloat(), height.toFloat())
    if (kind == "text") painter.words(canvas, box, part) { drawKind(canvas) }
    else painter.pictures(canvas, box, wait, part) { drawKind(canvas) }
    // A last frame without the look has to follow the last one with it.
    when (val next = wait.next) {
      null -> Unit
      0L -> postInvalidateOnAnimation()
      else -> postInvalidateDelayed(next)
    }
  }

  private fun drawKind(canvas: Canvas) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && canvas.isHardwareAccelerated &&
      (kind == "photo" || kind == "tile")) {
      val pixels = retained ?: PicturePixels.forTile(messageId, ordinal)
      if (pixels != null) {
        // The queue only needs the selected thumbnail. Keep it until promotion so a
        // change from draft ID to uploaded ID cannot uncover an empty image view.
        if (kind == "tile" || image() == null) {
          retained = pixels
          pixels.draw(canvas, RectF(0f, 0f, width.toFloat(), height.toFloat()))
          return
        }
        retained = null
      }
    }
    super.dispatchDraw(canvas)
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (paint.alpha == 0) return
    val wait = if (kind == "text") wait else null
    if (wait != null) {
      box.set(0f, 0f, width.toFloat(), height.toFloat())
      painter.bubble(canvas, box, cornerRadius, paint.color, wait, wait.part)
      return
    }
    if (kind == "queue") {
      val inset = dash.strokeWidth / 2
      dash.color = paint.color
      canvas.drawRoundRect(inset, inset, width - inset, height - inset, cornerRadius, cornerRadius, dash)
    } else {
      canvas.drawRoundRect(0f, 0f, width.toFloat(), height.toFloat(), cornerRadius, cornerRadius, paint)
    }
  }

  internal companion object {
    private val SENT = setOf("text", "media", "files")

    // Only mounted native cells participate. Recycling unregisters the old identity.
    val attached = linkedSetOf<T3MessageBubbleView>()
  }
}
