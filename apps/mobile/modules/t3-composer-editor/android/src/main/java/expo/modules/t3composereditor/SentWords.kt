package expo.modules.t3composereditor

import android.graphics.RectF
import android.text.Layout
import kotlin.math.abs

/**
 * Where the words of a laid out text are. [x] and [y] place the layout in the view that draws it.
 * Only the edges of words are measured, and once, because a draft's layout is empty after a send.
 */
internal class WordPlaces(layout: Layout, x: Float, y: Float) {
  val text: String = layout.text.toString()
  private val edges = FloatArray(text.length + 1) { Float.NaN }
  private val lineStarts = IntArray(layout.lineCount + 1)
  private val lineRights = FloatArray(layout.lineCount)
  private val lineTops = FloatArray(layout.lineCount + 1)
  private val baselines = FloatArray(layout.lineCount)

  /** Text that runs from right to left has its words in another order than its letters. */
  val usable: Boolean

  init {
    for (line in 0 until layout.lineCount) {
      lineStarts[line] = layout.getLineStart(line)
      lineRights[line] = x + layout.getLineRight(line)
      lineTops[line] = y + layout.getLineTop(line)
      baselines[line] = y + layout.getLineBaseline(line)
    }
    lineStarts[layout.lineCount] = text.length
    lineTops[layout.lineCount] = y + layout.height
    var leftToRight = text.length <= LONGEST
    if (leftToRight) {
      for (offset in 0..text.length) {
        if (!isEdge(offset)) continue
        if (offset < text.length && layout.isRtlCharAt(offset)) leftToRight = false
        edges[offset] = x + layout.getPrimaryHorizontal(offset)
      }
    }
    usable = leftToRight
  }

  private fun isEdge(offset: Int): Boolean {
    if (offset == 0 || offset == text.length) return true
    val before = text[offset - 1]
    val after = text[offset]
    return !before.isLetterOrDigit() || !after.isLetterOrDigit()
  }

  fun lineOf(offset: Int): Int {
    val found = lineStarts.binarySearch(offset)
    return if (found >= 0) minOf(found, baselines.size - 1) else -found - 2
  }

  fun baseline(offset: Int) = baselines[lineOf(offset)]

  /** The room that the characters from [start] up to [end] take, or null inside a word. */
  fun place(start: Int, end: Int): RectF? {
    val line = lineOf(start)
    val left = edges[start]
    val right = if (end == lineStarts[line + 1]) lineRights[line] else edges[end]
    if (left.isNaN() || right.isNaN() || right <= left) return null
    return RectF(left, lineTops[line], right, lineTops[line + 1])
  }

  private companion object {
    const val LONGEST = 1200
  }
}

/** Neighboring words that stand the same way in the draft and in the bubble. */
internal class SharedWords(
  val from: RectF,
  val fromBaseline: Float,
  val to: RectF,
  val toBaseline: Float
) {
  /** Set the same way in both, so that one can stand in for the other. */
  val alike = abs(from.width() - to.width()) < 1f && abs(from.height() - to.height()) < 2f
}

/** Pairs the words of a draft with those of the bubble it became. */
internal class WordMatch(private val draft: WordPlaces) {
  val shared = mutableListOf<SharedWords>()

  /** The bubble shows something the draft does not, such as a chip or a list's bullet. */
  var addsMore = false
    private set
  private var read = 0
  private val taken = BooleanArray(draft.text.length)

  fun showsMore() {
    addsMore = true
  }

  /** Call for each of the bubble's texts, from top to bottom. */
  fun add(bubble: WordPlaces) {
    if (!bubble.usable) return showsMore()
    val text = bubble.text
    // Where each of the bubble's characters stands in the draft.
    val from = IntArray(text.length) { -1 }
    var word = 0
    while (word < text.length) {
      if (text[word].isWhitespace()) {
        word++
        continue
      }
      var end = word
      while (end < text.length && !text[end].isWhitespace()) end++
      if (!find(text, word, end, from)) addsMore = true
      word = end
    }
    var start = 0
    while (start < text.length) {
      if (from[start] < 0) {
        start++
        continue
      }
      var end = start + 1
      var last = start
      while (
        end < text.length &&
          bubble.lineOf(end) == bubble.lineOf(start) &&
          (text[end].isWhitespace() || from[end] == from[start] + end - start) &&
          from[start] + end - start < draft.text.length &&
          draft.lineOf(from[start] + end - start) == draft.lineOf(from[start]) &&
          (text[end].isWhitespace() == draft.text[from[start] + end - start].isWhitespace())
      ) {
        if (!text[end].isWhitespace()) last = end
        end++
      }
      pair(bubble, start, last + 1, from[start])
      start = last + 1
    }
  }

  private fun pair(bubble: WordPlaces, start: Int, end: Int, at: Int) {
    val to = bubble.place(start, end)
    val place = draft.place(at, at + end - start)
    if (to == null || place == null) {
      addsMore = true
      return
    }
    taken.fill(true, at, at + end - start)
    shared += SharedWords(place, draft.baseline(at), to, bubble.baseline(start))
  }

  /** Skips the draft's markup to find a word; failing that, looks for it a little further on. */
  private fun find(text: String, start: Int, end: Int, from: IntArray): Boolean {
    val source = draft.text
    var at = read
    for (index in start until end) {
      while (at < source.length && source[at] != text[index] && isMarkup(source[at])) at++
      if (at == source.length || source[at] != text[index]) {
        val found = source.indexOf(text.substring(start, end), read)
        if (found < 0 || found > read + LOOK_AHEAD) {
          from.fill(-1, start, end)
          return false
        }
        for (offset in start until end) from[offset] = found + offset - start
        read = found + end - start
        return true
      }
      from[index] = at++
    }
    read = at
    return true
  }

  /** What only the draft shows: the markup. */
  fun leftover(): List<RectF> {
    val places = mutableListOf<RectF>()
    val text = draft.text
    var start = 0
    while (start < text.length) {
      if (taken[start] || text[start].isWhitespace()) {
        start++
        continue
      }
      var end = start + 1
      while (
        end < text.length &&
          !taken[end] &&
          !text[end].isWhitespace() &&
          draft.lineOf(end) == draft.lineOf(start)
      ) {
        end++
      }
      draft.place(start, end)?.let { places += it }
      start = end
    }
    return places
  }

  private fun isMarkup(char: Char) = char.isWhitespace() || char in MARKUP

  private companion object {
    const val MARKUP = "*_~`#>[]()-+\\"
    const val LOOK_AHEAD = 60
  }
}
