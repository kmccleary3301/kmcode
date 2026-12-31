package expo.modules.t3composereditor

import android.animation.ValueAnimator
import android.graphics.BlendMode
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.RuntimeShader
import android.os.Build
import android.os.SystemClock
import android.view.animation.PathInterpolator
import androidx.annotation.RequiresApi

/**
 * A sent message no agent has yet. All views of the message share it, so a cell that replaces
 * another goes on from where that one was.
 */
internal class SentWait private constructor() {
  private val born = SystemClock.uptimeMillis()
  private var mutedFrom = 1f
  private var smokeFrom = 1f
  private var changed = born
  private var waiting = true

  /** How muted the words and pictures are, from 1 to 0. Their color comes back first. */
  val muted: Float get() = level(mutedFrom, clear, CLEAR_MS)

  /** How much of the smoke shows, from 1 to 0. It thins out behind the words. */
  val smoke: Float get() = level(smokeFrom, thin, THIN_MS)

  private fun level(from: Float, out: PathInterpolator, duration: Float): Float {
    val time = (SystemClock.uptimeMillis() - changed).toFloat()
    return if (waiting) from + (1 - from) * mute.getInterpolation((time / MUTE_MS).coerceAtMost(1f))
    else from * (1 - out.getInterpolation((time / duration).coerceAtMost(1f)))
  }

  /** Seconds the grey has drifted. It comes to rest on a message that nobody picks up. */
  val drift: Float
    get() = drifting.getInterpolation(age / DRIFT_MS) * DRIFT_MS / 1000

  private val age get() = (SystemClock.uptimeMillis() - born).toFloat().coerceAtMost(DRIFT_MS)

  /** When the next frame differs from this one, or null when it does not. */
  val next: Long?
    get() = when {
      !waiting || SystemClock.uptimeMillis() - changed < MUTE_MS || age < SMOOTH_MS -> 0L
      age < DRIFT_MS -> 33L
      else -> null
    }

  private fun turn(waiting: Boolean) {
    if (this.waiting == waiting) return
    mutedFrom = muted
    smokeFrom = smoke
    this.waiting = waiting
    changed = SystemClock.uptimeMillis()
    if (!ValueAnimator.areAnimatorsEnabled()) changed -= THIN_MS.toLong()
  }

  companion object {
    private const val MUTE_MS = 240f
    private const val CLEAR_MS = 420f
    private const val THIN_MS = 1_000f
    private const val SMOOTH_MS = 4_000f
    private const val DRIFT_MS = 30_000f
    private val mute = PathInterpolator(0.33f, 1f, 0.68f, 1f)
    private val clear = PathInterpolator(0.3f, 0.5f, 0.3f, 1f)
    private val thin = PathInterpolator(0.5f, 1f, 0.89f, 1f)
    private val drifting = PathInterpolator(0.2f, 0.33f, 0.6f, 1f)
    private val all = linkedMapOf<String, SentWait>()

    fun of(id: String): SentWait? {
      val wait = all[id] ?: return null
      if (wait.smoke > 0f) return wait
      all.remove(id)
      return null
    }

    fun set(id: String, waiting: Boolean) {
      val known = all[id]
      if (known != null) known.turn(waiting)
      else if (waiting) {
        all[id] = SentWait()
        if (all.size > 16) all.remove(all.keys.first())
      }
    }
  }
}

/** Draws the look of a [SentWait]. */
internal class SentWaitPainter(private val density: Float) {
  private val shader: Any? = if (Build.VERSION.SDK_INT >= 33) RuntimeShader(SMOKE) else null
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val veil = Paint()
  private val layer = Paint()
  private val colors = ColorMatrix()

  /** The bubble itself: its own color where nothing waits, drifting grey where something does. */
  fun bubble(canvas: Canvas, box: RectF, radius: Float, color: Int, wait: SentWait, ink: Float = 1f, alpha: Float = 1f) {
    val part = wait.smoke * ink
    val grey = luminance(color)
    val dark = grey < 0.5f
    val low = shade(if (dark) grey * 0.72f else grey + (1 - grey) * 0.5f)
    val high = shade(if (dark) grey + (1 - grey) * 0.11f else grey * 0.9f)
    fill.shader = null
    if (Build.VERSION.SDK_INT >= 33 && canvas.isHardwareAccelerated) {
      fill.shader = smoke(box, wait, part, color, low, high)
    } else {
      fill.color = mix(color, mix(low, high, 0.5f), part)
    }
    fill.alpha = (255 * alpha).toInt()
    canvas.drawRoundRect(box, radius, radius, fill)
  }

  /** What is in the bubble, muted. */
  fun words(canvas: Canvas, box: RectF?, wait: SentWait, ink: Float = 1f, draw: () -> Unit) {
    val part = wait.muted * ink
    colors.setSaturation(1 - part)
    layer.colorFilter = ColorMatrixColorFilter(colors)
    layer.alpha = (255 * (1 - 0.45f * part)).toInt()
    val save = canvas.saveLayer(box, layer)
    draw()
    canvas.restoreToCount(save)
  }

  /** Pictures without a bubble around them: grey, with the same smoke over them. */
  fun pictures(canvas: Canvas, box: RectF, wait: SentWait, ink: Float = 1f, draw: () -> Unit) {
    val part = wait.muted * ink
    colors.setSaturation(1 - part)
    val light = 1 - 0.3f * part
    colors.postConcat(ColorMatrix().apply { setScale(light, light, light, 1f) })
    layer.colorFilter = ColorMatrixColorFilter(colors)
    layer.alpha = 255
    val save = canvas.saveLayer(box, layer)
    draw()
    if (Build.VERSION.SDK_INT >= 33 && canvas.isHardwareAccelerated) {
      veil.shader = smoke(box, wait, wait.smoke * ink, Color.TRANSPARENT, SMOKE_LOW, SMOKE_HIGH)
      veil.blendMode = BlendMode.SRC_ATOP
      canvas.drawRect(box, veil)
    }
    canvas.restoreToCount(save)
  }

  @RequiresApi(33)
  private fun smoke(box: RectF, wait: SentWait, part: Float, rest: Int, low: Int, high: Int) =
    (shader as RuntimeShader).apply {
      setFloatUniform("origin", box.left, box.top)
      setFloatUniform("unit", 104 * density)
      setFloatUniform("time", wait.drift)
      setFloatUniform("part", part)
      setColorUniform("rest", rest)
      setColorUniform("low", low)
      setColorUniform("high", high)
    }

  private companion object {
    val SMOKE_LOW = Color.argb(120, 0, 0, 0)
    val SMOKE_HIGH = Color.argb(46, 255, 255, 255)

    // Two octaves of gradient noise that drift apart while they change.
    const val SMOKE = """
      uniform float2 origin;
      uniform float unit;
      uniform float time;
      uniform float part;
      layout(color) uniform half4 rest;
      layout(color) uniform half4 low;
      layout(color) uniform half4 high;

      float3 slope(float3 p) {
        p = fract(p * float3(0.1031, 0.1030, 0.0973));
        p += dot(p, p.yxz + 33.33);
        return fract((p.xxy + p.yxx) * p.zyx) * 2.0 - 1.0;
      }
      float corner(float3 cell, float3 at, float3 o) { return dot(slope(cell + o), at - o); }
      float noise(float3 p) {
        float3 cell = floor(p);
        float3 at = p - cell;
        float3 u = at * at * at * (at * (at * 6.0 - 15.0) + 10.0);
        return mix(
          mix(
            mix(corner(cell, at, float3(0.0, 0.0, 0.0)), corner(cell, at, float3(1.0, 0.0, 0.0)), u.x),
            mix(corner(cell, at, float3(0.0, 1.0, 0.0)), corner(cell, at, float3(1.0, 1.0, 0.0)), u.x),
            u.y),
          mix(
            mix(corner(cell, at, float3(0.0, 0.0, 1.0)), corner(cell, at, float3(1.0, 0.0, 1.0)), u.x),
            mix(corner(cell, at, float3(0.0, 1.0, 1.0)), corner(cell, at, float3(1.0, 1.0, 1.0)), u.x),
            u.y),
          u.z);
      }
      half4 main(float2 at) {
        float2 p = (at - origin) / unit;
        float n = noise(float3(p.x + time * 0.34, p.y - time * 0.12, time * 0.42 + 3.0));
        n += 0.5 * noise(float3(p.x * 2.1 - time * 0.2, p.y * 2.1 + time * 0.16, time * 0.55 + 11.0));
        float tone = smoothstep(-0.55, 0.55, n);
        half4 grey = mix(low, high, half(tone));
        half4 color = mix(rest, grey, half(part));
        return half4(color.rgb * color.a, color.a);
      }
    """

    fun luminance(color: Int) =
      (0.2126f * Color.red(color) + 0.7152f * Color.green(color) + 0.0722f * Color.blue(color)) / 255

    fun shade(level: Float) = (255 * level).toInt().coerceIn(0, 255).let { Color.rgb(it, it, it) }

    fun mix(from: Int, to: Int, part: Float) = Color.argb(
      (Color.alpha(from) + (Color.alpha(to) - Color.alpha(from)) * part).toInt(),
      (Color.red(from) + (Color.red(to) - Color.red(from)) * part).toInt(),
      (Color.green(from) + (Color.green(to) - Color.green(from)) * part).toInt(),
      (Color.blue(from) + (Color.blue(to) - Color.blue(from)) * part).toInt()
    )
  }
}
