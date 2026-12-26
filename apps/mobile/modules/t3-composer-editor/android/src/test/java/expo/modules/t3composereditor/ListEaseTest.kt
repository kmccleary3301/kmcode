package expo.modules.t3composereditor

import android.view.View
import android.widget.FrameLayout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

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
