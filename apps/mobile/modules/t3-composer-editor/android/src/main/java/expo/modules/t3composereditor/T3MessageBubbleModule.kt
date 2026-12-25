package expo.modules.t3composereditor

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Build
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
      Prop("sentAt") { view: T3MessageBubbleView, value: Double -> view.nextSentAt = value.toLong() }
      Prop("absorbs") { view: T3MessageBubbleView, value: Boolean -> view.absorbs = value }
      OnViewDidUpdateProps { view: T3MessageBubbleView -> view.applyMessage() }
    }
  }
}

/** A user message's bubble. It paints its own shape so [T3SendFlight] can draw shape and text apart. */
class T3MessageBubbleView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.TRANSPARENT }
  var cornerRadius = 0f
    private set
  val bubbleColor: Int get() = paint.color
  var messageId = ""
    private set
  var sentAt = 0L
    private set

  /** The text disappears into this view, which keeps its own content and stays where it is. */
  var absorbs = false
  internal var nextMessageId = ""
  internal var nextSentAt = 0L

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

  /** The list reuses rows, so one view can move on to another message while the first is in flight. */
  fun applyMessage() {
    if (nextMessageId == messageId && nextSentAt == sentAt) return
    if (nextMessageId != messageId && !absorbs) T3SendFlight.withdraw(this)
    messageId = nextMessageId
    sentAt = nextSentAt
    if (isAttachedToWindow) T3SendFlight.offer(this)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    T3SendFlight.offer(this)
  }

  override fun onDetachedFromWindow() {
    T3SendFlight.withdraw(this)
    super.onDetachedFromWindow()
  }

  /** Hidden in the list while the flight draws it. */
  internal fun setCarried(carried: Boolean) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) transitionAlpha = if (carried) 0f else 1f
  }

  internal fun drawContent(canvas: Canvas) = dispatchDraw(canvas)

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (paint.alpha == 0) return
    canvas.drawRoundRect(
      0f,
      0f,
      width.toFloat(),
      height.toFloat(),
      cornerRadius,
      cornerRadius,
      paint
    )
  }
}
