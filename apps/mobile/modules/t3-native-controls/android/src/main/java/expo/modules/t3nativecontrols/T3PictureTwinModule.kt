package expo.modules.t3nativecontrols

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.drawable.BitmapDrawable
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView

/**
 * Finds a picture on the page for its full-screen copy: where it stands, and its pixels, which are
 * there long before the full picture has been read again.
 */
class T3PictureTwinModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3PictureTwin")

    AsyncFunction("find") { tags: List<Int>, copy: Boolean ->
      tags.firstNotNullOfOrNull { tag ->
        val image = appContext.findView<View>(tag)?.picture() ?: return@firstNotNullOfOrNull null
        val drawable = image.drawable
        val picture = RectF(0f, 0f, drawable.intrinsicWidth.toFloat(), drawable.intrinsicHeight.toFloat())
        image.imageMatrix.mapRect(picture)
        // A cropped picture shows as much as its view, a fitted one leaves room around it.
        if (!picture.intersect(0f, 0f, image.width.toFloat(), image.height.toFloat())) {
          return@firstNotNullOfOrNull null
        }
        val origin = IntArray(2).also(image::getLocationInWindow)
        val density = image.resources.displayMetrics.density
        mapOf(
          "tag" to tag,
          "x" to (origin[0] + picture.left) / density,
          "y" to (origin[1] + picture.top) / density,
          "width" to picture.width() / density,
          "height" to picture.height() / density,
          "picture" to if (copy) PictureTwins.keep(drawable)?.let {
            mapOf("id" to it, "width" to drawable.intrinsicWidth, "height" to drawable.intrinsicHeight)
          } else null
        )
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("show") { tag: Int, shown: Boolean ->
      appContext.findView<View>(tag)?.alpha = if (shown) 1f else 0f
    }.runOnQueue(Queues.MAIN)

    View(T3PictureTwinView::class) {
      Prop("picture") { view: T3PictureTwinView, id: Int -> view.show(id) }
    }
  }

  private fun View.picture(): ImageView? {
    if (this is ImageView) {
      val drawable = drawable ?: return null
      return takeIf {
        drawable.intrinsicWidth > 0 && drawable.intrinsicHeight > 0 && getGlobalVisibleRect(Rect())
      }
    }
    if (this !is ViewGroup) return null
    return (0 until childCount).firstNotNullOfOrNull { getChildAt(it).picture() }
  }
}

private object PictureTwins {
  private var id = 0
  private var kept: Bitmap? = null

  /** The page may give its bitmap back to be drawn over while the copy is still up. */
  fun keep(drawable: android.graphics.drawable.Drawable): Int? {
    val bitmap = (drawable as? BitmapDrawable)?.bitmap ?: return null
    kept = bitmap.copy(bitmap.config ?: Bitmap.Config.ARGB_8888, false) ?: return null
    return ++id
  }

  fun take(wanted: Int) = kept.takeIf { wanted == id }.also { kept = null }
}

class T3PictureTwinView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
  private val bounds = Rect()
  private var bitmap: Bitmap? = null
  private var shown = 0

  init {
    setWillNotDraw(false)
  }

  fun show(id: Int) {
    if (id == shown) return
    shown = id
    bitmap = PictureTwins.take(id)
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    val picture = bitmap ?: return
    bounds.set(0, 0, width, height)
    canvas.drawBitmap(picture, null, bounds, paint)
  }
}
