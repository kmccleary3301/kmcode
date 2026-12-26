package expo.modules.t3composereditor

import android.view.View
import android.view.ViewGroup
import android.widget.ScrollView
import kotlin.math.exp

/** How long [settle] takes to come to rest. */
internal const val SETTLE_MS = 480L
internal const val SPRING = 17f

/** A critically damped spring: it leaves gently, never overshoots, and eases into place. */
internal fun settle(elapsed: Long): Float {
  if (elapsed >= SETTLE_MS) return 1f
  val phase = SPRING * elapsed / 1000f
  return 1f - (1f + phase) * exp(-phase)
}

internal fun firstScrollView(parent: ViewGroup): ScrollView? {
  for (index in 0 until parent.childCount) {
    val child = parent.getChildAt(index)
    if (child is ScrollView) return child
    if (child is ViewGroup) firstScrollView(child)?.let { return it }
  }
  return null
}

/** This view's top left corner inside [ancestor], including scrolling and transforms. */
internal fun View.positionIn(ancestor: View): FloatArray {
  val own = IntArray(2)
  val outer = IntArray(2)
  getLocationInWindow(own)
  ancestor.getLocationInWindow(outer)
  return floatArrayOf((own[0] - outer[0]).toFloat(), (own[1] - outer[1]).toFloat())
}

/** The outgoing and incoming viewport are never legible together. */
internal fun viewportInk(phase: Float): Float {
  if (phase < 0f) return 0f
  val remaining = 1f - phase.coerceAtMost(1f)
  return 1f - 0.94f * remaining * remaining * remaining
}
