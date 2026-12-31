package expo.modules.t3composereditor

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Color
import android.view.View
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.ScrollView
import android.widget.TextView
import java.time.Duration
import org.robolectric.shadows.ShadowSystemClock
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], manifest = Config.NONE)
class ListEaseTest {
  private val context = RuntimeEnvironment.getApplication()
  private val content = FrameLayout(context)
  private val area = FrameLayout(context)
  private val containers = FrameLayout(context)
  private val prompt = View(context)
  private val reply = View(context)
  private val rows = Rows()
  private val space = SpaceEase(rows)

  init {
    content.layout(0, 0, 300, 800)
    content.addView(area)
    area.addView(containers)
    containers.addView(prompt)
    containers.addView(reply)
    area.layout(0, 0, 300, 800)
    containers.layout(0, 0, 300, 800)
    prompt.layout(0, 0, 300, 100)
    reply.layout(0, 100, 300, 800)
  }

  private fun follow(scroll: Int, top: Int = 0) {
    area.offsetTopAndBottom(top - area.top)
    rows.note(content, scroll)
    assertFalse(space.step(content, 1f))
  }

  @Test
  @GraphicsMode(GraphicsMode.Mode.NATIVE)
  fun aReusedDecoderBufferCannotChangeTheQueuedThumbnail() {
    val bitmap = Bitmap.createBitmap(1024, 512, Bitmap.Config.ARGB_8888)
    bitmap.eraseColor(Color.MAGENTA)
    val pixels = stableThumbnail(bitmap)
    bitmap.eraseColor(Color.BLUE)
    assertEquals(512, pixels.width)
    assertEquals(256, pixels.height)
    assertEquals(Color.MAGENTA, pixels.getPixel(100, 100))
    assertEquals(Color.BLUE, bitmap.getPixel(100, 100))
  }

  private fun line(top: Int, bottom: Int, kind: String = "thread-markdown", value: String = "hello") =
    TextView(context).apply {
      text = value
      setTag(com.facebook.react.R.id.view_tag_native_id, kind)
      measure(View.MeasureSpec.makeMeasureSpec(300, View.MeasureSpec.EXACTLY),
        View.MeasureSpec.makeMeasureSpec(bottom - top, View.MeasureSpec.EXACTLY))
      layout(0, top, 300, bottom)
      containers.addView(this)
    }

  @Test
  fun aPageTurnNeedsTheNewKeyedChildAtTheMeasuredEnd() {
    containers.removeView(reply)
    val cell = FrameLayout(context)
    containers.addView(cell)
    cell.layout(0, 100, 300, 800)
    cell.addView(View(context).apply { id = 1 })
    rows.note(content, 0)
    rows.notePage(content, null)
    rows.rest()
    rows.note(content, 0)
    assertFalse(rows.replacedEnd())
    cell.removeAllViews()
    cell.addView(View(context).apply { id = 2 })
    containers.bottom += 90
    rows.note(content, 90)
    assertFalse(rows.replacedEnd())
    cell.bottom += 90
    rows.note(content, 90)
    assertTrue(rows.replacedEnd())
  }

  @Test
  fun aShortReplyDoesNotStartToScrollOnItsEstimatedHeight() {
    containers.removeAllViews()
    line(0, 500)
    line(500, 800)
    rows.note(content, 0)
    containers.bottom += 220
    content.bottom += 220
    rows.note(content, 220)
    space.step(content, 2.625f)
    rows.waiting = true
    assertFalse(rows.pageReady(content, 800))
    ShadowSystemClock.advanceBy(Duration.ofMillis(20))
    containers.bottom -= 220
    content.bottom -= 220
    rows.note(content, 0)
    assertFalse(space.step(content, 2.625f))
    assertTrue(rows.pageReady(content, 800))
    assertEquals(0f, content.translationY)
  }

  @Test
  fun anExpandingStepCanReplaceTheHeldPageBeforeTheListCatchesUp() {
    containers.removeAllViews()
    line(0, 500)
    val step = line(500, 800)
    rows.note(content, 0)
    containers.bottom += 90
    content.bottom += 90
    rows.note(content, 90)
    space.step(content, 2.625f)
    rows.waiting = true
    assertFalse(rows.pageReady(content, 800))
    step.bottom += 120
    rows.note(content, 90)
    assertTrue(rows.pageReady(content, 800))
  }

  @Test
  fun aPageNeedsContiguousCellsAndConversationInkAtTheActualEdge() {
    containers.removeAllViews()
    line(0, 100, "thread-status")
    val text = line(100, 400)
    val footer = line(400, 800, "thread-agents-footer")
    rows.note(content, 0)
    assertTrue(rows.pageReady(content, 400))
    text.alpha = 0f
    assertFalse(rows.pageReady(content, 800))
    text.alpha = 1f
    text.offsetTopAndBottom(80)
    rows.note(content, 0)
    assertFalse(rows.pageReady(content, 800))
    text.offsetTopAndBottom(-80)
    rows.note(content, 0)
    footer.visibility = View.INVISIBLE
    assertTrue(rows.pageReady(content, 400))
    containers.removeAllViews()
    rows.note(content, 0)
    assertFalse(rows.pageReady(content, 400))
    line(0, 100, "thread-wait")
    val answer = line(100, 800, value = "")
    rows.note(content, 0)
    assertFalse(rows.pageReady(content, 400))
    answer.text = "new answer"
    answer.layout(0, 100, 300, 800)
    assertTrue(rows.pageReady(content, 400))
    rows.note(content, 700)
    assertFalse(rows.pageReady(content, 100))
  }

  /** A picture held for these would swallow their motion and end in a jump. */
  @Test
  fun rowsThatCloseASpaceTogetherAreNotAHoleInThePage() {
    containers.removeAllViews()
    line(0, 300)
    val answer = line(300, 500)
    val next = line(500, 800)
    rows.note(content, 0)
    answer.translationY = 116f
    answer.clipBounds = android.graphics.Rect(0, 0, 300, 84)
    next.translationY = 60f
    assertTrue(rows.pageReady(content, 700))
    next.offsetTopAndBottom(20)
    rows.note(content, 0)
    assertFalse(rows.pageReady(content, 700))
  }

  @Test
  fun aTallPageNeedsEitherVisibleFeedbackOrAReadyRenderer() {
    containers.removeAllViews()
    val frame = FrameLayout(context)
    frame.setTag(com.facebook.react.R.id.view_tag_native_id, "thread-page-pending")
    containers.addView(frame)
    frame.layout(0, 0, 300, 800)
    val widget = WebView(context)
    frame.addView(widget)
    widget.right = 300
    widget.bottom = 800
    rows.note(content, 350)
    assertFalse(rows.pageReady(content, 300))
    val cover = FrameLayout(context)
    val label = View(context)
    frame.addView(cover)
    cover.addView(label)
    cover.layout(0, 0, 300, 800)
    label.layout(0, 0, 300, 40)
    assertTrue(rows.pageReady(content, 300, 40))
    assertEquals(500f, label.y, 0f)
    rows.note(content, 100)
    assertTrue(rows.pageReady(content, 300, 40))
    assertEquals(250f, label.y, 0f)
    frame.removeView(cover)
    frame.setTag(com.facebook.react.R.id.view_tag_native_id, null)
    assertTrue(rows.pageReady(content, 300))
  }

  @Test
  fun aRoundedPageEdgeDoesNotStartACollapseDuringAFling() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup()
    try {
      activity.get().setContentView(content)
      containers.removeAllViews()
      val page = line(0, 4925, "thread-html")
      rows.note(content, 1200)
      page.bottom = 4924
      assertNull(rows.shrinkingPage())
      rows.note(content, 1200)
      RowEase(rows).step(600, 1f, 10, false, folding = true)
      assertEquals(0f, page.translationY)
      page.bottom = 260
      assertEquals(page, rows.shrinkingPage())
      page.bottom = 4925
      rows.note(content, 4925)
      page.bottom = 260
      assertNull(rows.shrinkingPage())
    } finally {
      activity.pause().stop().destroy()
    }
  }

  @Test
  fun aRetryStartsAtTheVisibleLoadingLabelAndMovesToTheCollapsedPage() {
    containers.removeAllViews()
    val page = line(400, 2200, "thread-html")
    val answer = line(2200, 2300)
    containers.bottom = 2300
    val ease = RowEase(rows)
    rows.note(content, 1700)
    ease.step(600, 1f, 0, false)
    page.bottom = 500
    answer.offsetTopAndBottom(-1700)
    containers.bottom = 600
    for (now in listOf(10L, 145L, 500L)) {
      rows.note(content, 0)
      ease.step(600, 1f, now, false, folding = true, inset = 60)
      assertEquals(230f + 170f * settle(now - 10), page.y, 0.1f)
      assertEquals(500f, answer.y, 0f)
    }
  }

  @Test
  fun aCloseCanCrossItsOwnGapButStillNeedsRealContent() {
    containers.removeAllViews()
    val heading = line(0, 260, "thread-status")
    val answer = line(403, 743)
    containers.bottom = 743
    val ease = RowEase(rows)
    rows.note(content, 143)
    ease.step(600, 1f, 0, false)
    // Scroll consumes the full shrink below the heading. The answer stays put.
    containers.bottom = 600
    answer.offsetTopAndBottom(-143)
    for (now in listOf(10L, 145L, 500L)) {
      rows.note(content, 0)
      ease.step(600, 1f, now, false, folding = true)
      assertEquals(260f, answer.y, 0f)
      assertEquals(-143f * (1f - settle(now - 10)), heading.y, 0.1f)
      assertTrue(rows.pageReady(content, 600))
      answer.alpha = 0f
      assertFalse(rows.pageReady(content, 600))
      answer.alpha = 1f
    }
  }

  @Test
  fun aTallCloseKeepsOnlyTheExposedPartOfTheLastPage() {
    containers.removeAllViews()
    val body = line(0, 500, value = "Body\n".repeat(40))
    line(500, 600)
    containers.bottom = 600
    rows.note(content, 0)
    val gap = android.graphics.Rect()
    for (shift in listOf(-1200, -420, -100, 0)) {
      body.translationY = shift.toFloat()
      rows.exposed(content, 40, 600, gap)
      assertEquals(minOf(-shift, 460), gap.height())
      if (shift != 0) assertEquals(500, gap.bottom)
    }
    containers.removeAllViews()
    rows.note(content, 0)
    rows.exposed(content, 40, 600, gap)
    assertEquals(560, gap.height())
  }

  @Test
  fun resizingTheClipCannotExposeAnUnpaintedTail() {
    containers.removeAllViews()
    line(0, 260)
    val next = line(260, 800, value = "")
    rows.note(content, 0)
    assertTrue(rows.pageReady(content, 260))
    assertFalse(rows.pageReady(content, 600))
    next.text = "the reply"
    next.layout(0, 260, 300, 800)
    assertTrue(rows.pageReady(content, 600))
    content.translationY = -800f
    assertFalse(rows.pageReady(content, 600))
  }

  /** A long reply leaves the screen by the space under its last line. */
  @Test
  fun theEndOfAReplyInViewIsNotAReplyYetToCome() {
    containers.removeAllViews()
    val reply = FrameLayout(context)
    reply.setTag(com.facebook.react.R.id.view_tag_native_id, "thread-markdown")
    containers.addView(reply)
    reply.layout(0, 0, 300, 680)
    val text = line(0, 640)
    containers.removeView(text)
    reply.addView(text)
    line(680, 1200)
    rows.note(content, 650)
    assertTrue(rows.pageReady(content, 400))
    reply.removeView(text)
    assertFalse(rows.pageReady(content, 400))
  }

  @Test
  fun aMeasuredTableWaitsForItsVisibleSegmentsEvenBesideAnotherMessage() {
    containers.removeAllViews()
    line(0, 120)
    val table = FrameLayout(context)
    table.setTag(com.facebook.react.R.id.view_tag_native_id, "thread-markdown")
    containers.addView(table)
    table.layout(0, 120, 300, 800)
    table.addView(View(context).apply { layout(0, 0, 300, 680) })
    rows.note(content, 0)
    assertTrue(rows.pageReady(content, 120))
    assertFalse(rows.pageReady(content, 550))
    val cell = line(0, 110)
    containers.removeView(cell)
    table.addView(cell)
    cell.layout(0, 0, 300, 110)
    assertTrue(rows.pageReady(content, 220))
    rows.note(content, 350)
    assertFalse(rows.pageReady(content, 450))
    cell.layout(0, 300, 300, 410)
    assertTrue(rows.pageReady(content, 450))
  }

  @Test
  fun openingPlacesTheMeasuredCellsAboveTheFooterFromTheFirstDraw() {
    containers.alpha = 0f
    content.bottom = 840
    prompt.layout(0, 350, 300, 490)
    reply.layout(0, 650, 300, 735)
    rows.note(content, 40)
    assertTrue(rows.placeOpening(content, 520, -1))
    fun y(view: View) = rows[view].top + view.translationY + content.translationY - rows.scroll
    assertEquals(1f, containers.alpha)
    assertEquals(395f, y(reply))
    assertEquals(255f, y(prompt))
    // The next measurement moves both virtual positions and the physical end.
    containers.bottom = 1120
    content.bottom = 1160
    rows.note(content, 640)
    assertFalse(rows.endIsMeasured())
    rows.placeOpening(content, 520, -1)
    assertEquals(395f, y(reply))
    assertEquals(255f, y(prompt))
    prompt.layout(0, 895, 300, 1035)
    reply.layout(0, 1035, 300, 1120)
    rows.note(content, 640)
    rows.placeOpening(content, 520, -1)
    assertEquals(395f, y(reply))
    assertEquals(255f, y(prompt))
    assertEquals(0f, content.translationY)
    assertTrue(rows.endIsMeasured())
    assertEquals(0f, reply.translationY)
    assertEquals(0f, prompt.translationY)
  }

  @Test
  fun openingAtAMessageClampsToTheRealEndWhenItsReplyIsShort() {
    prompt.setTag(com.facebook.react.R.id.view_tag_native_id, "thread-open-target")
    prompt.layout(0, 400, 300, 500)
    reply.layout(0, 500, 300, 800)
    rows.note(content, 0)
    rows.placeOpening(content, 300, 18)
    assertEquals(18f, prompt.y + content.translationY)
    rows.placeOpening(content, 300, -1)
    assertEquals(40f, prompt.y + content.translationY)
    reply.bottom = 560
    rows.note(content, 0)
    rows.placeOpening(content, 300, 18)
    assertEquals(140f, prompt.y + content.translationY)
    assertEquals(240f, reply.y + content.translationY)
  }

  @Test
  fun sendCutsOnlyRemoteHistoryAtAnyDensityOrOrientation() {
    assertEquals(0, historyCut(210, 420, 1f))
    assertEquals(211, historyCut(211, 420, 1f))
    assertEquals(0, historyCut(720, 2200, 3f))
    assertEquals(721, historyCut(721, 2200, 3f))
    assertEquals(900, historyCut(900, 420, 1f))
    assertEquals(0, historyCut(0, 0, 2.625f))
  }

  @Test
  fun aFlingWaitsForTheWindowAtTheRealScrollOffset() {
    containers.removeAllViews()
    containers.bottom = 2500
    line(100, 900)
    val next = line(1600, 1684)
    rows.note(content, 1600)
    assertFalse(rows.pageReady(content, 600))
    assertEquals(1600, rows.scroll)
    next.bottom = 2300
    rows.note(content, 1600)
    assertTrue(rows.pageReady(content, 600))
  }

  @Test
  fun adjacentRepliesEnterAtTheFirstDrawThatFitsBoth() {
    for (view in listOf(prompt, reply)) {
      view.setTag(com.facebook.react.R.id.view_tag_native_id, "thread-reply-pair")
    }
    rows.note(content, 0)
    content.translationY = 190f
    rows.revealReplies(content, 300, true)
    assertEquals(0f, prompt.transitionAlpha)
    assertEquals(0f, reply.transitionAlpha)
    content.translationY = 100f
    rows.revealReplies(content, 300, true)
    assertEquals(1f, prompt.transitionAlpha)
    assertEquals(1f, reply.transitionAlpha)
  }

  @Test
  fun aReplyPairCanMountLastCellFirstWhileTheListIsMoving() {
    for (view in listOf(prompt, reply)) {
      view.setTag(com.facebook.react.R.id.view_tag_native_id, "thread-reply-pair")
    }
    prompt.bottom = 0
    rows.note(content, 0)
    content.translationY = 100f
    rows.revealReplies(content, 300, true)
    assertEquals(0f, reply.transitionAlpha)
    prompt.bottom = 100
    rows.note(content, 0)
    rows.revealReplies(content, 300, true)
    assertEquals(1f, reply.transitionAlpha)
    assertEquals(1f, prompt.transitionAlpha)
  }

  @Test
  fun aPromotedPromptWaitsForTheMeasuredReplyInsteadOfFollowingTheEstimate() {
    val promotion = PromotedRow("photos", 214)
    rows.note(content, 300)
    for (size in listOf(905, 385, 301, 140)) {
      content.bottom = 800 + size - 214
      rows.note(content, 300 + size - 214)
      assertFalse(space.step(content, 2.625f, reserve = promotion.correction(size, 140)))
      assertEquals(300f, rows.scroll - content.translationY)
    }
    content.bottom = 872
    rows.note(content, 372)
    assertTrue(space.step(content, 2.625f))
    assertEquals(300f, rows.scroll - content.translationY)
    var previous = 300f
    repeat(40) {
      ShadowSystemClock.advanceBy(Duration.ofMillis(16))
      rows.note(content, 372)
      space.step(content, 2.625f)
      val position = rows.scroll - content.translationY
      assertTrue(position in previous..372f)
      previous = position
    }
    assertEquals(372f, previous)
  }

  @Test
  fun replyGrowthDuringDismissalKeepsItsOwnMotion() {
    rows.note(content, 300)
    content.bottom += 160
    rows.note(content, 460)
    assertTrue(space.step(content, 1f, edgeShift = 120f))
    assertEquals(280f, content.translationY)
    // The list takes the same 120 px in its scroll range.
    rows.note(content, 340)
    assertTrue(space.step(content, 1f, edgeShift = 0f))
    assertEquals(160f, content.translationY, 0.1f)
  }

  /** After Stop the strip leaves, and the buttons of the reply come one or more commits later. */
  @Test
  fun theStripAboveTheComposerNeverDropsThePageAtOnce() {
    for (later in listOf(0, 1, 6)) {
      space.reset()
      content.bottom = 1000
      content.translationY = 0f
      rows.note(content, 1000)
      rows.note(content, 1000)
      var shown = 0f
      var lowest = 0f
      fun frame(strip: Int = 0, growth: Int = 0) {
        ShadowSystemClock.advanceBy(Duration.ofMillis(16))
        content.bottom += growth
        rows.note(content, 1000)
        // The content end follows the edge, and the new row pushes what is above it up.
        val above = content.bottom - 1000
        space.step(content, 2.625f, edgeShift = 126f - above, strip = strip)
        val next = content.translationY
        assertTrue("$later: $shown to $next", kotlin.math.abs(next - shown) <= 20f)
        shown = next
        lowest = maxOf(lowest, next)
      }
      frame(strip = -126, growth = if (later == 0) 94 else 0)
      for (index in 1..90) frame(growth = if (index == later) 94 else 0)
      assertEquals("$later", 32f, shown, 0.6f)
      assertTrue("$later: $lowest", lowest <= 33f)
    }
  }

  /** The inset under the list can follow the card some frames later. */
  @Test
  fun thePageFollowsACardOverTheComposer() {
    for (card in listOf(500, -500)) for (late in listOf(0, 3)) {
      space.reset()
      content.bottom = 1000
      content.translationY = 0f
      rows.note(content, 1000)
      rows.note(content, 1000)
      var scroll = 1000
      var shown = 0f
      for (index in 0..40) {
        ShadowSystemClock.advanceBy(Duration.ofMillis(16))
        if (index == late) scroll += card
        val edge = if (index < late) -card.toFloat() else if (late > 0 && index == late) 0f else null
        rows.note(content, scroll)
        space.step(content, 2.625f, anchor = 0, edgeShift = edge, card = if (index == 0) card else 0)
        val next = content.translationY - (scroll - 1000)
        if (index == 0) assertEquals("$card $late", 0f, next, 1f)
        assertTrue("$card $late: $shown to $next", kotlin.math.abs(next - shown) <= 80f)
        shown = next
      }
      assertEquals("$card $late", -card.toFloat(), shown, 0.6f)
    }
  }

  /** "Thinking" goes as an approval arrives, a frame or more behind it. */
  @Test
  fun aRowThatGoesWithACardDoesNotSendThePagePastItsEnd() {
    val lift = CardLift()
    lift.start(600)
    var shown = lift.step()
    var taken = 0f
    for (index in 1..24) {
      ShadowSystemClock.advanceBy(Duration.ofMillis(16))
      if (index == 4) {
        lift.step()
        assertTrue(lift.take(-90f))
        taken = 90f
      }
      val next = lift.step() + taken
      assertTrue("$index: $shown to $next", next <= shown + 0.5f && next >= taken - 0.5f)
      shown = next
    }
    assertEquals(taken, shown, 0.5f)
    assertFalse(lift.take(50f))
  }

  @Test
  fun aPageStillMovesWhenACardOverTheKeyboardLeavesOnlyAStrip() {
    val list = ScrollView(context)
    list.addView(content)
    list.layout(0, 0, 300, 2000)
    list.setPadding(0, 0, 0, 1900)
    rows.note(content, 0)
    rows.note(content, 0)
    space.hold(300f)
    space.step(content, 1f, anchor = 0, edgeShift = 800f)
    assertEquals(1100f, content.translationY, 1f)
  }

  @Test
  fun sendFollowsThePresentedEdgeAcrossKeyboardAndQueueChanges() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup()
    try {
      val root = FrameLayout(activity.get())
      activity.get().setContentView(root)
      val list = ScrollView(activity.get())
      val composer = View(context)
      val edge = View(context)
      root.addView(list)
      root.addView(composer)
      root.addView(edge)
      list.addView(content)
      root.layout(0, 0, 300, 800)
      list.layout(0, 0, 300, 800)
      list.setPadding(0, 0, 0, 400)
      content.layout(0, 0, 300, 800)
      area.layout(0, 0, 300, 800)
      containers.layout(0, 0, 300, 800)
      composer.layout(0, 464, 300, 500)
      edge.layout(0, 400, 300, 400)
      list.scrollTo(0, 340)
      rows.note(content, list.scrollY)
      val target = SendDestination(list, content, composer, edge, rows, 60, 0)

      // A 100 px insertion follows a 60 px return. The keyboard drops
      // 300 px and the last queue strip releases 48 px before padding updates.
      containers.addView(View(context).apply { layout(0, 800, 300, 900) })
      val bubble = containers.getChildAt(2)
      content.bottom = 900
      list.scrollTo(0, 500)
      rows.note(content, list.scrollY)
      composer.offsetTopAndBottom(300)
      edge.offsetTopAndBottom(348)
      val shift = target.correction(true)
      assertEquals(348f, shift)
      assertEquals(112f, target.remaining(rows, bubble, shift))

      list.setPadding(0, 0, 0, 52)
      list.scrollTo(0, 152)
      rows.note(content, list.scrollY)
      assertEquals(0f, target.correction(true))
      assertEquals(112f, target.remaining(rows, bubble, 0f))

      edge.offsetTopAndBottom(-1)
      assertEquals(0f, target.correction(true))
      assertEquals(-1f, target.correction(true, moving = true))
      assertEquals(0f, edge.endCorrection(list, content))
    } finally {
      activity.pause().stop().destroy()
    }
  }

  @Test
  fun incompatibleLinesNeverShareInk() {
    for (ms in 0L..240L) assertEquals(0f, outgoingInk(ms) * incomingInk(ms))
    assertEquals(1f, outgoingInk(90))
    assertEquals(1f, incomingInk(180))
  }

  @Test
  fun horizontalTravelLeadsTheSharedVerticalAndListClock() {
    assertEquals(.5f, travel(75, 150), .002f)
    assertEquals(1f, travel(150, 150), 0f)
    assertEquals(.5f, travel(120), .002f)
    assertEquals(104f, (112 + 96) * travel(120), .5f)
    assertEquals(1f, travel(240), 0f)
    assertEquals(0f, travel(-1), 0f)
    for (ms in 0L..240L) {
      assertTrue(travel(ms) <= travel(ms + 1))
      assertTrue(travel(ms) <= travel(ms, 150))
    }
  }

  @Test
  fun burstRetargetsOneBoundedGlideAndStopsWithoutReversing() {
    ScrollView(context).apply {
      addView(content)
      layout(0, 0, 1080, 2200)
    }
    rows.note(content, 0)
    var scroll = 1708
    var shown = 0f
    val steps = mutableListOf<Float>()
    var moving = true
    for (frame in 0..100) {
      if (frame == 12) scroll += 400
      if (frame == 20) scroll -= 120
      ShadowSystemClock.advanceBy(Duration.ofMillis(16))
      rows.note(content, scroll)
      moving = space.step(content, 2.625f)
      val next = scroll - content.translationY
      steps += next - shown
      assertTrue(next in shown..scroll.toFloat())
      assertTrue(next - shown <= 42.01f)
      shown = next
      if (!moving) break
    }
    assertEquals(0f, steps.first())
    assertTrue(steps[1] < steps[2])
    assertEquals(steps[11], steps[12], 0.01f)
    assertTrue(steps[12] > 40f)
    assertTrue(steps.last() < 1f)
    assertEquals(scroll.toFloat(), shown)
    assertFalse(moving)
  }

  @Test
  fun catchingUpOnHistoryShowsTheEndInTheFirstFrame() {
    val list = ScrollView(context)
    list.addView(content)
    list.layout(0, 0, 300, 800)
    rows.note(content, 0)
    content.layout(0, 0, 300, 8800)
    list.scrollTo(0, 8000)
    rows.note(content, list.scrollY)
    val moving = space.step(content, 2.625f)
    assertEquals(8000f, list.scrollY - content.translationY)
    assertFalse(moving)
  }

  @Test
  fun aDisjointShorterTailReplacesTheOldViewportEvenUnderTheKeyboard() {
    val list = ScrollView(context)
    list.addView(content)
    list.layout(0, 0, 300, 800)
    list.setPadding(0, 0, 0, 350)
    content.bottom = 24800
    rows.note(content, 24350)
    containers.removeAllViews()
    containers.addView(View(context).apply { layout(0, 0, 300, 800) })
    content.bottom = 800
    rows.note(content, 350)
    assertFalse(space.step(content, 2.625f))
    assertEquals(0f, content.translationY)
  }

  @Test
  fun theLastFlingOffsetCannotMoveAReplacementWindowOffscreen() {
    content.bottom = 4000
    rows.note(content, 3550)
    content.translationY = 3200f
    assertEquals(3200f, content.translationY)
    // Fabric catches up at the same scroll offset and replaces both rows.
    containers.removeAllViews()
    containers.addView(View(context).apply { layout(0, 3200, 300, 4000) })
    rows.note(content, 3550)
    assertFalse(space.step(content, 2.625f))
    assertEquals(0f, content.translationY)
  }

  @Test
  fun aBurstThatOutrunsTheViewportMovesInOneStepUntilItIsScreensAway() {
    val list = ScrollView(context)
    list.addView(content)
    list.layout(0, 0, 300, 800)
    content.layout(0, 0, 300, 1800)
    rows.note(content, 0)
    rows.note(content, 450)
    assertTrue(space.step(content, 1f))
    rows.note(content, 900)
    assertTrue(space.step(content, 1f))
    assertEquals(900f, content.translationY, 1f)
    var shown = content.translationY
    repeat(26) {
      ShadowSystemClock.advanceBy(Duration.ofMillis(16))
      rows.note(content, 900)
      space.step(content, 1f)
      assertTrue("$shown to ${content.translationY}", content.translationY in 0f..shown)
      shown = content.translationY
    }
    assertEquals(0f, shown)
    rows.note(content, 3300)
    assertFalse(space.step(content, 1f))
    assertEquals(0f, content.translationY)
  }

  @Test
  fun aDragTakesOverAnUnfinishedGlideWhereItIsDrawn() {
    val list = ScrollView(context)
    list.addView(content)
    list.layout(0, 0, 300, 400)
    content.layout(0, 0, 300, 800)
    rows.note(content, 250)
    list.scrollTo(0, 400)
    rows.note(content, list.scrollY)
    assertTrue(space.step(content, 1f))
    space.takeOver(list)
    assertEquals(250, list.scrollY)
    assertEquals(0f, content.translationY)
    list.scrollBy(0, -50)
    rows.note(content, list.scrollY)
    space.reset(content)
    assertEquals(200f, list.scrollY - content.translationY)
  }

  @Test
  fun oneLineStillFollowsTheOriginalSpring() {
    rows.note(content, 0)
    rows.note(content, 64)
    assertTrue(space.step(content, 2.625f))
    repeat(10) {
      ShadowSystemClock.advanceBy(Duration.ofMillis(16))
      rows.note(content, 64)
      space.step(content, 2.625f)
      assertEquals(64f * settle((it + 1) * 16L), 64f - content.translationY, 0.01f)
    }
  }

  @Test
  fun anInlineDisclosureClearsOnlyTheObstructionAndRestoresItsOpener() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup()
    try {
      val list = ScrollView(activity.get())
      activity.get().setContentView(list)
      list.addView(content)
      list.layout(0, 0, 300, 500)
      list.setPadding(0, 0, 0, 50)
      content.layout(0, 0, 300, 1200)
      prompt.layout(0, 700, 300, 800)
      list.scrollTo(0, 400)
      // 50 px fit below the row. The next 100 must be revealed.
      repeat(3) {
        val origin = FoldOrigin("row", true, prompt.layoutTop(list), false)
        val open = Disclosure(true, list, prompt, 60, null)
        assertFalse(open.step(list, 0, true))
        prompt.bottom = 950
        assertTrue(open.step(list, 10, true))
        assertEquals(500, list.scrollY)
        val close = Disclosure(false, list, prompt, 60, origin)
        prompt.bottom = 800
        for (ms in listOf(60L, 120L, 270L)) {
          prompt.translationY = -100f * (1 - settle(ms))
          close.step(list, ms, true)
          assertEquals(400, list.scrollY)
        }
      }
      // The body and the end move on separate commits. Neither the
      // opener's nor its ancestor's paint belongs in the scroll target.
      list.scrollTo(0, 750)
      val pinned = FoldOrigin("row", true, prompt.layoutTop(list), true)
      val reveal = Disclosure(true, list, prompt, 60, null)
      prompt.bottom = 950
      content.bottom = 1350
      reveal.step(list, 0, true)
      val undo = Disclosure(false, list, prompt, 60, pinned)
      prompt.bottom = 800
      undo.step(list, 10, true)
      content.bottom = 1200
      containers.translationY = 170f
      undo.step(list, 26, true)
      assertEquals(750, list.scrollY)
      containers.translationY = 0f
      list.scrollTo(0, 400)
      val closed = FoldOrigin("row", false, 1423, false)
      val reopened = FoldOrigin("row", true, 1795, true)
      assertTrue(closed.reversedBy(reopened))
      assertFalse(closed.reversedBy(reopened.copy(atEnd = false)))
      assertFalse(closed.reversedBy(reopened.copy(key = "other")))
      assertFalse(closed.reversedBy(closed))
      val tallClose = closed.copy(tall = true, at = 1000)
      assertTrue(tallClose.returnedBy(reopened.copy(atEnd = false, at = 1300)))
      assertFalse(tallClose.returnedBy(reopened.copy(at = 2500)))
      assertFalse(tallClose.returnedBy(reopened.copy(key = "other", at = 1300)))
      assertFalse(closed.returnedBy(reopened))
      val tall = Disclosure(true, list, prompt, 60, null)
      prompt.bottom = 1600
      tall.step(list, 500, false)
      assertEquals(640, list.scrollY)
    } finally {
      activity.pause().stop().destroy()
    }
  }

  @Test
  @GraphicsMode(GraphicsMode.Mode.NATIVE)
  fun aSearchHitIsFoundOnItsOwnLineWhateverTheMarkup() {
    val row = FrameLayout(context)
    val lines = listOf("Job one done.\nJob two done.", "First 1\nThe juniper needle, found\nLast 3")
      .mapIndexed { index, words ->
        TextView(context).apply {
          text = words
          setPadding(0, 7, 0, 0)
          row.addView(this)
          measure(View.MeasureSpec.makeMeasureSpec(900, View.MeasureSpec.EXACTLY), 0)
          layout(0, index * 500, 900, index * 500 + measuredHeight)
        }
      }
    val found = 507 + lines[1].layout.getLineTop(1)
    assertEquals(found, row.textTop("The **juniper** `needle`, found"))
    assertEquals(found, row.textTop("The juniper needle, found\n\nLast [3](https://example.com)…"))
    assertEquals(7, row.textTop("Job one"))
    assertNull(row.textTop("spruce"))
    assertNull(row.textTop("…"))
  }

  @Test
  fun insertedStepsStayBelowTheMovingHeading() {
    val ease = RowEase(rows)
    rows.note(content, 0)
    ease.step(600, 1f, 0, false)
    val step = line(100, 220)
    val detail = line(220, 340)
    reply.offsetTopAndBottom(240)
    for (now in listOf(10L, 145L, 500L)) {
      rows.note(content, 240)
      ease.step(600, 1f, now, false, folding = true)
      assertEquals(prompt.y + prompt.height, step.y, 0.1f)
      assertEquals(step.y + step.height, detail.y, 0.1f)
      for (view in listOf(step, detail)) {
        assertTrue(view.y + (view.clipBounds?.bottom ?: view.height) <= reply.y + 1f)
      }
      assertEquals(240f * (1f - settle(now - 10)), prompt.y, 0.1f)
      assertNull(prompt.clipBounds)
    }
  }

  /** The list guesses the height of a new row and puts the next one there before it has measured. */
  @Test
  fun aStepNobodySawAtItsFirstPlaceComesInWithTheHeading() {
    val ease = RowEase(rows)
    rows.note(content, 0)
    ease.step(600, 1f, 0, false)
    val step = line(100, 220)
    val detail = line(700, 760)
    reply.offsetTopAndBottom(660)
    rows.note(content, 240)
    ease.step(600, 1f, 10, false, folding = true)
    rows.waiting = true
    detail.offsetTopAndBottom(-480)
    reply.offsetTopAndBottom(-480)
    rows.note(content, 240)
    ease.step(600, 1f, 26, false, folding = true)
    rows.waiting = false
    for (now in listOf(42L, 145L, 400L)) {
      rows.note(content, 240)
      ease.step(600, 1f, now, false, folding = true)
      assertEquals(prompt.y + prompt.height, step.y, 0.1f)
      assertEquals(step.y + step.height, detail.y, 0.1f)
    }
  }

  @Test
  fun aTallCloseThatTurnsBackPutsEveryRowInPlace() {
    val ease = RowEase(rows)
    rows.note(content, 0)
    ease.step(600, 1f, 0, false)
    containers.removeView(reply)
    prompt.bottom = 900
    val again = line(900, 960)
    rows.note(content, 500)
    assertFalse(ease.step(600, 1f, 10, false, folding = true, resting = true))
    assertEquals(0f, prompt.y, 0f)
    assertEquals(900f, again.y, 0f)
  }

  @Test
  fun closingAtTheEndRetargetsSurvivorsFromTheirVisiblePosition() {
    val ease = RowEase(rows)
    rows.note(content, 143)
    ease.step(600, 1f, 0, false)
    rows.note(content, 0)
    assertTrue(ease.step(600, 1f, 10, false, folding = true))
    assertEquals(-143f, prompt.y)
    rows.note(content, 0)
    ease.step(600, 1f, 145, false, folding = true)
    assertEquals(-143f * (1f - settle(135)), prompt.y, 0.5f)
    val shown = prompt.y
    area.offsetTopAndBottom(40)
    rows.note(content, 0)
    ease.step(600, 1f, 161, false, folding = true)
    assertEquals(shown, prompt.y + area.top, 0.01f)
    rows.note(content, 0)
    assertFalse(ease.step(600, 1f, 700, false))
    assertEquals(0f, prompt.translationY, 0f)
  }

  @Test
  fun aBodyThatGrowsCarriesTheRowsBelowBeforeTheListHasMovedThem() {
    val ease = RowEase(rows)
    rows.note(content, 0)
    ease.step(600, 1f, 0, false)
    val below = reply.top
    // The list moves the reply two frames after the prompt has grown.
    val heights = listOf(20, 60, 110, 150, 150, 150)
    heights.forEachIndexed { frame, grown ->
      prompt.bottom = 100 + grown
      reply.offsetTopAndBottom(below + (heights.getOrNull(frame - 2) ?: 0) - reply.top)
      rows.note(content, 0)
      ease.step(600, 1f, 16L * (frame + 1), false, folding = true, body = prompt)
      assertEquals((prompt.bottom + below - 100).toFloat(), reply.y, 0f)
      assertNull(prompt.clipBounds)
    }
  }

  @Test
  fun aRowThatStaysIsNotCoveredByTheStepsThatFadeAboveIt() {
    val ease = RowEase(rows)
    val step = line(100, 220)
    reply.offsetTopAndBottom(120)
    rows.note(content, 0)
    ease.step(600, 1f, 0, false)
    // The reply already has the step's place in the list, and the step still fades there.
    reply.offsetTopAndBottom(-121)
    rows.note(content, 0)
    ease.step(600, 1f, 16, false, folding = true)
    assertEquals(220f, reply.y, 0f)
    assertNull(reply.clipBounds)
    rows.note(content, 0)
    ease.step(600, 1f, 200, false, folding = true)
    assertNull(reply.clipBounds)
    assertEquals(reply.y - step.y, step.clipBounds.bottom.toFloat(), 1f)
  }

  @Test
  fun everyClampedFoldReleasesAllLostHeight() {
    rows.note(content, 250)
    repeat(10) {
      rows.note(content, 600)
      assertTrue(space.step(content, 1f))
      ShadowSystemClock.advanceBy(Duration.ofMillis(120))
      rows.note(content, 600)
      space.step(content, 1f)
      follow(250)
      assertEquals(0f, content.translationY)
    }
  }

  @Test
  fun aShortThreadClampedAcrossTheScrollBoundaryKeepsNoOffset() {
    rows.note(content, 10)
    follow(0, 35)
    assertEquals(0f, content.translationY)
  }

  @Test
  fun aFadingStepIsClippedBeforeTheReplyInAShortThread() {
    fold(0)
  }

  @Test
  fun aFadingStepIsClippedBeforeTheReplyAtTheEnd() {
    fold(180)
  }

  private fun fold(scroll: Int) {
    val step = View(context)
    containers.addView(step, 1)
    step.layout(0, 100, 300, 280)
    reply.offsetTopAndBottom(180)
    val ease = RowEase(rows)
    rows.note(content, scroll)
    ease.step(800, 1f, 100L, watching = false)
    // The step still draws during its exit. The reply already owns its space.
    reply.offsetTopAndBottom(-180)
    rows.note(content, 0)
    ease.step(800, 1f, 120L, watching = true)
    assertEquals(280f - scroll, reply.y)
    rows.note(content, 0)
    ease.step(800, 1f, 240L, watching = true)
    assertEquals((reply.y - step.y).toInt(), step.clipBounds?.bottom)
    assertEquals(null, reply.clipBounds)
  }

  @Test
  fun replacingTheFooterWithTheReplyAcrossCommitsKeepsThePromptStill() {
    rows.note(content, 300)
    content.bottom -= 162
    rows.note(content, 138)
    assertTrue(space.step(content, 2.625f))
    repeat(8) {
      assertEquals(300f, rows.scroll - content.translationY)
      ShadowSystemClock.advanceBy(Duration.ofMillis(16))
      rows.note(content, 138)
      space.step(content, 2.625f)
    }
    content.bottom += 233
    rows.note(content, 371)
    assertTrue(space.step(content, 2.625f))
    assertEquals(300f, rows.scroll - content.translationY, 8f)
    repeat(60) {
      ShadowSystemClock.advanceBy(Duration.ofMillis(16))
      rows.note(content, 371)
      space.step(content, 2.625f)
    }
    assertEquals(0f, content.translationY)
  }

  /** The step row, the header and the buttons of a reply change in three commits. */
  @Test
  fun theEndOfATurnNeverMovesThePageBackAndForth() {
    var end = 300
    var shown = 300f
    fun frame(change: Int = 0) {
      ShadowSystemClock.advanceBy(Duration.ofMillis(16))
      content.bottom += change
      end += change
      rows.note(content, end)
      space.step(content, 2.625f)
      val next = end - content.translationY
      assertTrue("$shown to $next", next >= shown - 1f)
      shown = next
    }
    rows.note(content, end)
    frame(233)
    repeat(5) { frame() }
    frame(-84)
    repeat(3) { frame() }
    assertTrue(content.translationY in 20f..60f)
    frame(-161)
    repeat(3) { frame() }
    frame(146)
    repeat(60) { frame() }
    assertEquals(434f, shown)
  }

  @Test
  fun motionWaitsForAHeldPicture() {
    rows.note(content, 300)
    content.bottom += 160
    rows.note(content, 460)
    space.step(content, 2.625f)
    repeat(4) {
      ShadowSystemClock.advanceBy(Duration.ofMillis(16))
      space.stall(16)
      rows.note(content, 460)
      assertTrue(space.step(content, 2.625f))
      assertEquals(160f, content.translationY)
    }
    ShadowSystemClock.advanceBy(Duration.ofMillis(16))
    rows.note(content, 460)
    space.step(content, 2.625f)
    assertTrue(content.translationY in 140f..159f)
  }

  @Test
  fun aReplyEstimatedAtMoreThanAPageKeepsThePromptStill() {
    val list = ScrollView(context)
    list.addView(content)
    list.layout(0, 0, 300, 800)
    content.layout(0, 0, 300, 1800)
    area.layout(0, 0, 300, 1800)
    containers.layout(0, 0, 300, 1800)
    reply.layout(0, 100, 300, 1800)
    rows.note(content, 1000)
    content.bottom -= 160
    rows.note(content, 840)
    assertTrue(space.step(content, 2.625f))
    content.bottom += 2000
    containers.bottom += 2000
    rows.note(content, 2840)
    assertTrue(space.step(content, 2.625f))
    assertEquals(1000f, rows.scroll - content.translationY)
    ShadowSystemClock.advanceBy(Duration.ofMillis(16))
    content.bottom -= 1800
    containers.bottom -= 1800
    reply.bottom += 200
    rows.note(content, 1040)
    space.step(content, 2.625f)
    assertEquals(1000f, rows.scroll - content.translationY, 20f)
  }

  @Test
  fun aReplyEstimatedAboveTheLastRowKeepsThePageStill() {
    val list = ScrollView(context)
    list.addView(content)
    list.layout(0, 0, 300, 800)
    content.layout(0, 0, 300, 1800)
    area.layout(0, 0, 300, 1800)
    containers.layout(0, 0, 300, 1800)
    reply.layout(0, 100, 300, 1700)
    val wait = View(context).also(containers::addView)
    wait.layout(0, 1700, 300, 1800)
    rows.note(content, 1000)
    containers.addView(View(context).apply { layout(0, 1700, 300, 1750) })
    wait.layout(0, 3700, 300, 3800)
    containers.bottom += 2000
    content.bottom += 2000
    rows.note(content, 3000)
    assertTrue(space.step(content, 2.625f))
    assertEquals(1000f, rows.scroll - content.translationY)
  }

  @Test
  fun aRowThatRisesFurtherThanTheScrollIsPutBack() {
    prompt.layout(0, 0, 300, 5000)
    reply.layout(0, 5000, 300, 6000)
    val spare = View(context)
    containers.addView(spare)
    spare.layout(0, 9000, 300, 9100)
    rows.note(content, 5100)
    assertEquals(0, rows.slip(800))
    prompt.bottom -= 3500
    reply.offsetTopAndBottom(-3500)
    spare.offsetTopAndBottom(-8000)
    rows.note(content, 5100 - 3630)
    assertEquals(130, rows.slip(800))
    rows.note(content, 1470)
    assertEquals(0, rows.slip(800))
  }

  @Test
  fun aTemporaryRowCannotLeaveTheReceiptAboveTheKeyboard() {
    rows.note(content, 100)
    space.hold(30f)
    follow(50)
    assertEquals(0f, content.translationY)
    rows.note(content, 70)
    assertTrue(space.step(content, 1f))
    assertEquals(20f, content.translationY)
  }

  @Test
  fun measuringHistoryAboveTheSameRowsOnlyMovesTheNewStep() {
    val list = ScrollView(context)
    list.layout(0, 0, 300, 800)
    list.addView(content)
    area.offsetTopAndBottom(3000)
    content.bottom = 3800
    rows.note(content, 3000)
    area.offsetTopAndBottom(-2911)
    content.bottom -= 2911
    rows.note(content, 89)
    assertFalse(space.step(content, 2.625f))
    assertEquals(0f, content.translationY)
    area.offsetTopAndBottom(2911)
    content.bottom += 2911 + 90
    rows.note(content, 3090)
    assertTrue(space.step(content, 2.625f))
    assertEquals(90f, content.translationY)
  }

  @Test
  fun aRecycledCellFromBelowTheViewportCannotBecomeTheScrollAnchor() {
    val parked = View(context)
    containers.addView(parked)
    parked.layout(0, 1800, 300, 1900)
    rows.note(content, 200)
    parked.offsetTopAndBottom(-1800)
    follow(200)
    assertEquals(0f, content.translationY)
  }

  @Test
  fun aNewLeadingCellCannotDisplaceThePreviousVisibleAnchor() {
    val spare = View(context)
    containers.addView(spare)
    spare.layout(0, 1030, 300, 1130)
    rows.note(content, 250)
    spare.offsetTopAndBottom(-1030)
    rows.note(content, 210)
    assertEquals(0, space.visibleJump(content))
  }

  @Test
  fun aHiddenWaitDoesNotClipASecondLineOrPassItsMotionToTheNextStep() {
    val ease = RowEase(rows)
    containers.removeView(reply)
    val wait = FrameLayout(context)
    wait.addView(View(context).apply { alpha = 0f })
    containers.addView(wait)
    wait.layout(0, 100, 300, 180)
    rows.note(content, 0)
    ease.step(800, 1f, 100L, watching = false, anchor = 0)
    prompt.layout(0, 0, 300, 170)
    wait.offsetTopAndBottom(70)
    rows.note(content, 0)
    assertFalse(ease.step(800, 1f, 120L, watching = false, anchor = 0))
    assertEquals(null, prompt.clipBounds)
    containers.removeView(wait)
    containers.addView(reply)
    reply.offsetTopAndBottom(70)
    rows.note(content, 0)
    assertFalse(ease.step(800, 1f, 136L, watching = false, anchor = 0))
    assertEquals(170f, reply.y)
  }

  @Test
  fun aReplacementKeepsAnOpeningLinesOffset() {
    val ease = RowEase(rows)
    rows.note(content, 0)
    ease.step(800, 1f, 100L, watching = false, anchor = 0)
    prompt.layout(0, 0, 300, 170)
    reply.offsetTopAndBottom(70)
    rows.note(content, 0)
    ease.step(800, 1f, 120L, watching = false, anchor = 0)
    containers.removeView(reply)
    val tool = View(context)
    containers.addView(tool)
    tool.layout(0, 170, 300, 260)
    rows.note(content, 0)
    ease.step(800, 1f, 136L, watching = false, anchor = 0)
    assertEquals(100f + 70f * settle(16L), tool.y, 0.01f)
    assertEquals(tool.y.toInt(), prompt.clipBounds?.bottom)
    assertEquals(0f, reply.translationY)
  }

  @Test
  fun aLateLineMovesOnlyTheFollowingRowsAndKeepsThemClipped() {
    val ease = RowEase(rows)
    rows.note(content, 0)
    ease.step(800, 1f, 100L, watching = false, anchor = 0)
    prompt.layout(0, 0, 300, 170)
    reply.offsetTopAndBottom(70)
    rows.note(content, 0)
    ease.step(800, 1f, 120L, watching = false, anchor = space.visibleJump(content))
    assertEquals(0f, prompt.y)
    assertEquals(100f, reply.y)
    assertEquals(100, prompt.clipBounds?.bottom)
    rows.note(content, 0)
    assertFalse(ease.step(800, 1f, 700L, watching = false, anchor = space.visibleJump(content)))
    assertEquals(170f, reply.y)
    assertEquals(null, prompt.clipBounds)
  }
}
