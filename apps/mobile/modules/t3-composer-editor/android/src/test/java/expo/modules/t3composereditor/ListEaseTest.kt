package expo.modules.t3composereditor

import android.graphics.Bitmap
import android.graphics.Color
import android.view.View
import android.widget.FrameLayout
import android.widget.ScrollView
import java.time.Duration
import org.robolectric.shadows.ShadowSystemClock
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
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

  private fun follow(scroll: Int, top: Int = 0, following: Boolean = true) {
    area.offsetTopAndBottom(top - area.top)
    rows.note(content, scroll)
    assertFalse(space.step(content, 1f, watching = following, following = following))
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
  fun sendCutsOnlyRemoteHistoryAtAnyDensityOrOrientation() {
    assertEquals(0, historyCut(210, 420, 1f))
    assertEquals(211, historyCut(211, 420, 1f))
    assertEquals(0, historyCut(720, 2200, 3f))
    assertEquals(721, historyCut(721, 2200, 3f))
    assertEquals(900, historyCut(900, 420, 1f))
    assertEquals(0, historyCut(0, 0, 2.625f))
  }

  @Test
  fun aLateMarkdownCellGetsItsOwnFirstPaintEvenWhenTheListTookLongerThanTheFlight() {
    val cellMountedAt = 340L
    assertTrue(awaitCaption(false, 340L - cellMountedAt))
    assertFalse(awaitCaption(false, 356L - cellMountedAt))
    assertTrue(awaitCaption(true, 499L - cellMountedAt))
    assertFalse(awaitCaption(true, 500L - cellMountedAt))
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
      moving = space.step(content, 2.625f, watching = true, following = true)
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
    val moving = space.step(content, 2.625f, watching = true, following = true)
    assertEquals(8000f, list.scrollY - content.translationY)
    assertFalse(moving)
  }

  @Test
  fun aBurstThatOutrunsTheViewportDropsTheRemainingGlide() {
    val list = ScrollView(context)
    list.addView(content)
    list.layout(0, 0, 300, 800)
    content.layout(0, 0, 300, 1800)
    rows.note(content, 0)
    rows.note(content, 450)
    assertTrue(space.step(content, 1f, watching = true, following = true))
    rows.note(content, 900)
    assertFalse(space.step(content, 1f, watching = true, following = true))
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
    assertTrue(space.step(content, 1f, watching = true, following = true))
    space.takeOver(list)
    assertEquals(250, list.scrollY)
    assertEquals(0f, content.translationY)
    list.scrollBy(0, -50)
    rows.note(content, list.scrollY)
    assertFalse(space.step(content, 1f, watching = false, following = false))
    assertEquals(200f, list.scrollY - content.translationY)
  }

  @Test
  fun oneLineStillFollowsTheOriginalSpring() {
    rows.note(content, 0)
    rows.note(content, 64)
    assertTrue(space.step(content, 2.625f, watching = true, following = true))
    repeat(10) {
      ShadowSystemClock.advanceBy(Duration.ofMillis(16))
      rows.note(content, 64)
      space.step(content, 2.625f, watching = true, following = true)
      assertEquals(64f * settle((it + 1) * 16L), 64f - content.translationY, 0.01f)
    }
  }

  @Test
  fun aClampedScrollLeavesRoomUntilNewLinesUseIt() {
    rows.note(content, 250)
    follow(210)
    assertEquals(-40f, content.translationY)
    follow(221)
    assertEquals(-29f, content.translationY)
    follow(250)
    assertEquals(0f, content.translationY)
  }

  @Test
  fun aStepThatOpensDoesNotHopWhenTheRoomBecomesScroll() {
    val list = ScrollView(context)
    list.addView(content)
    list.layout(0, 0, 300, 400)
    content.layout(0, 0, 300, 800)
    val ease = RowEase(rows)
    list.scrollTo(0, 100)
    rows.note(content, 100)
    list.scrollTo(0, 60)
    follow(60)
    ease.step(400, 1f, 100L, watching = false)
    assertEquals(-40f, content.translationY)
    space.releaseRoom(list)
    follow(list.scrollY, following = false)
    assertFalse(ease.step(400, 1f, 120L, watching = true))
    assertEquals(100, list.scrollY)
    assertEquals(0f, content.translationY)
    assertEquals(0f, prompt.translationY)
  }

  @Test
  fun aShortThreadUsesTheSameRoomAcrossTheScrollBoundary() {
    rows.note(content, 10)
    follow(0, 35)
    assertEquals(-45f, content.translationY)
    follow(0, 0)
    assertEquals(-10f, content.translationY)
    follow(10, 0)
    assertEquals(0f, content.translationY)
  }

  @Test
  fun aReaderScrollDoesNotAccumulateRoom() {
    rows.note(content, 250)
    follow(150, following = false)
    follow(120, following = false)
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
  fun anAnimatedReturnStillCarriesAConcurrentCorrection() {
    rows.note(content, 20)
    // The platform scrolls 30 px toward the end while remeasurement drops the
    // visible prompt by 45 px. The reply below it gets a different correction.
    prompt.offsetTopAndBottom(45)
    reply.offsetTopAndBottom(60)
    rows.note(content, 50)
    assertFalse(space.step(content, 1f, watching = true, following = true, scrolling = true))
    assertEquals(-15f, content.translationY)
    rows.note(content, 90)
    assertFalse(space.step(content, 1f, watching = true, following = true, scrolling = true))
    assertEquals(0f, content.translationY)
  }

  @Test
  fun growthThatIsStillHeldDoesNotBecomePermanentRoom() {
    rows.note(content, 100)
    space.hold(30f)
    follow(50)
    assertEquals(-20f, content.translationY)
    follow(70)
    assertEquals(0f, content.translationY)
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
    follow(210)
    assertEquals(-40f, content.translationY)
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
