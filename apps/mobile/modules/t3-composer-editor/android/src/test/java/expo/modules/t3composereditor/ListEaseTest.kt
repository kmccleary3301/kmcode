package expo.modules.t3composereditor

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Color
import android.view.View
import android.widget.FrameLayout
import android.widget.ScrollView
import android.widget.TextView
import java.time.Duration
import org.robolectric.shadows.ShadowSystemClock
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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

  @Test
  fun coldOpeningWaitsOnlyForTextOnThePage() {
    val text = TextView(context)
    text.setTag(com.facebook.react.R.id.view_tag_native_id, "thread-markdown")
    containers.addView(text)
    text.layout(0, 800, 300, 890)
    rows.note(content, 500)
    assertTrue(rows.openingTextReady(content, 300))
    assertFalse(rows.openingTextReady(content, 400))
    text.text = "Hello"
    assertTrue(rows.openingTextReady(content, 400))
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
  fun aFlingCanPassAnUnpaintedSlotWithoutChangingTheScrollPosition() {
    prompt.layout(0, 100, 300, 500)
    reply.layout(0, 500, 300, 900)
    reply.alpha = 0f
    rows.note(content, 700)
    assertEquals(400f, rows.paintOffset(700, 200, 1400))
    assertEquals(700, rows.scroll)
    reply.alpha = 1f
    assertEquals(0f, rows.paintOffset(700, 200, 1400))
    prompt.alpha = 0f
    assertEquals(-300f, rows.paintOffset(200, 200, 1400))
    assertEquals(0f, rows.paintOffset(100, 200, 200))
  }

  @Test
  fun aNarrowToolAtTheNewOffsetCannotDisplaceTheLastCoveredPage() {
    prompt.layout(0, 100, 300, 900)
    reply.layout(0, 1600, 300, 1684)
    rows.note(content, 1600)
    assertEquals(1300f, rows.paintOffset(1600, 600, 2500))
    assertTrue(rows.covered)
    assertEquals(1600, rows.scroll)
    reply.bottom = 2300
    rows.note(content, 1600)
    assertEquals(0f, rows.paintOffset(1600, 600, 2500))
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
  fun aTransparentMeasuringSlotCannotCountAsViewportCoverage() {
    content.bottom = 27076
    prompt.layout(0, 25256, 300, 27076)
    prompt.alpha = 0f
    reply.layout(0, 24100, 300, 25100)
    rows.note(content, 25256)
    for (offset in listOf(-83736f, 0f, 26092f)) {
      content.translationY = offset
      rows.keepVisible(content, 1820)
      val top = reply.top + content.translationY - rows.scroll
      assertTrue(top < 1820 && top + reply.height > 0)
    }
  }

  @Test
  fun theAgentsLinkCannotHideAnOffscreenReplyUnderTheKeyboard() {
    content.bottom = 26414
    prompt.layout(0, 25618, 300, 25835)
    reply.layout(0, 25835, 300, 26052)
    reply.alpha = 0f
    containers.addView(View(context).apply {
      layout(0, 26136, 300, 26251)
      translationY = 367f
      setTag(com.facebook.react.R.id.view_tag_native_id, "thread-agents-footer")
    })
    rows.note(content, 25542)
    content.translationY = -376f
    rows.keepVisible(content, 872)
    val drawn = prompt.top - rows.scroll + content.translationY
    assertTrue(drawn >= 0f && drawn + prompt.height <= 872f)
    assertEquals(25542, rows.scroll)
  }

  @Test
  fun aShortSurvivingLabelMustClearTheTopFadeWhileTheTailMounts() {
    prompt.layout(0, 100, 300, 184)
    reply.alpha = 0f
    rows.note(content, 5000)
    rows.keepVisible(content, 800)
    assertEquals(0f, prompt.top + content.translationY - rows.scroll)
  }

  @Test
  fun theLastFlingOffsetCannotMoveAReplacementWindowOffscreen() {
    content.bottom = 4000
    rows.note(content, 3550)
    content.translationY = rows.paintOffset(3550, 450, content.height)
    assertEquals(3200f, content.translationY)
    // Fabric catches up at the same scroll offset and replaces both rows.
    containers.removeAllViews()
    containers.addView(View(context).apply { layout(0, 3200, 300, 4000) })
    rows.note(content, 3550)
    assertFalse(space.step(content, 2.625f))
    assertEquals(0f, content.translationY)
  }

  @Test
  fun aBurstThatOutrunsTheViewportDropsTheRemainingGlide() {
    val list = ScrollView(context)
    list.addView(content)
    list.layout(0, 0, 300, 800)
    content.layout(0, 0, 300, 1800)
    rows.note(content, 0)
    rows.note(content, 450)
    assertTrue(space.step(content, 1f))
    rows.note(content, 900)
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
      val open = Disclosure("row", true, list, prompt, 60, null)
      assertFalse(open.step(list, 0, true))
      prompt.bottom = 950
      assertTrue(open.step(list, 10, true))
      assertTrue(open.step(list, 145, true))
      assertEquals(450, list.scrollY)
      assertFalse(open.step(list, 280, true))
      assertEquals(500, list.scrollY)
      val close = Disclosure("row", false, list, prompt, 60, open)
      prompt.bottom = 800
      assertFalse(close.step(list, 290, false))
      assertEquals(400, list.scrollY)
      val reopen = Disclosure("row", true, list, prompt, 60, close)
      prompt.bottom = 950
      reopen.step(list, 300, true)
      assertEquals(500, list.scrollY)
      // A fresh disclosure without a saved position stops at the padded top.
      val tall = Disclosure("tall", true, list, prompt, 60, null)
      prompt.bottom = 1600
      assertFalse(tall.step(list, 500, false))
      assertEquals(640, list.scrollY)
    } finally {
      activity.pause().stop().destroy()
    }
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
    assertEquals(300f, rows.scroll - content.translationY)
    ShadowSystemClock.advanceBy(Duration.ofMillis(16))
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
