package uk.co.nearmade

import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RulesTest {
    @Test fun quoteTracksSelectionAndRequiresConfirmedPrice() {
        val dish = Dish("a", "Cake", "", 300, "", emptyMap(), "", 2, true, photoUrl = "dish", smallPhotoUrl = "thumbnail")
        val kitchen = Kitchen("k", "", "", "", "", openDays = listOf(6), openFrom = "11:00", openTo = "20:00", noticeHours = 24,
            offersDelivery = true, deliveryRadiusKm = 1.0, deliveryFeePence = 100, minimumOrderPence = 300, reviewCount = 0, following = false, dishes = listOf(dish))
        val basket = Basket(kitchen, mapOf("a" to 1))
        val quote = QuoteRequest(basket, true, "CAKE", basket.dueAt("2027-07-17", "18:30"))
        assertEquals("2027-07-17T17:30:00Z", quote.fields().toMap()["dueAt"])
        assertEquals("CAKE", quote.fields().toMap()["code"])
        assertNull(basket.dueAt("2027-07-17", "18:"))
        assertNull(basket.dueAt("2027-03-28", "01:30"))
        val price = Price(300, 100, 30, totalPence = 370)
        assertTrue(quote.canContinue(price))
        assertTrue(quote.copy(code = null).needsCodeDecision("CAKE"))
        assertTrue(!quote.needsCodeDecision("CAKE"))
        assertTrue(!quote.copy(code = null).needsCodeDecision(""))
        assertTrue(!quote.canContinue(null))
        assertTrue(!quote.copy(dueAt = null).canContinue(price))
        assertTrue(!quote.canContinue(price.copy(subtotalPence = 299)))
        assertTrue(quote != quote.copy(code = null))
        assertTrue(quote != quote.copy(delivery = false))
        assertTrue(quote != quote.copy(basket = basket.with("a", 2)!!))
        val paused = kitchen.copy(paused = true)
        assertTrue(!quote.copy(basket = basket.copy(kitchen = paused)).canContinue(price))
        val bag = Bag("2027-07-17T16:00:00Z", "2027-07-17T18:00:00Z", 300, 2)
        val pickup = basket.copy(kitchen = paused.copy(dishes = listOf(dish.copy(bag = bag))))
        val today = QuoteRequest(pickup, false, null, pickup.dueAt("", ""))
        assertEquals(bag.until, today.dueAt)
        assertTrue(today.canContinue(Price(100, 0, 0, totalPence = 100)))
        assertEquals("thumbnail", kitchen.bannerUrl)
        assertEquals("cover", kitchen.copy(smallPhotoUrl = "cover").bannerUrl)
        assertEquals("dish", kitchen.copy(dishes = listOf(dish.copy(smallPhotoUrl = null))).bannerUrl)
    }

    @Test fun basketAddsUpAndFollowsTheMenu() {
        fun dish(id: String, price: Int) = Dish(id, id, "", price, "", emptyMap(), "", 10, true)
        val kitchen = Kitchen("k", "", "", "", "", openDays = listOf(6), openFrom = "11:00", openTo = "20:00", noticeHours = 24, offersDelivery = false, deliveryRadiusKm = 0.0, deliveryFeePence = 0, minimumOrderPence = 0, reviewCount = 0, following = false, dishes = listOf(dish("a", 500), dish("b", 300)))
        val basket = Basket(kitchen, emptyMap()).with("a", 2)!!.with("b", 1)!!
        assertEquals(3, basket.size); assertEquals(1300, basket.subtotalPence)
        assertEquals(1200, basket.updated(kitchen.copy(dishes = listOf(dish("a", 600))))!!.subtotalPence)
        assertNull(basket.updated(kitchen.copy(dishes = emptyList())))
        assertNull(basket.with("a", 0)!!.with("b", 0))
        fun item(id: String) = OrderItem(id, id, 2, 100, emptyMap(), "")
        val old = Order("o", "k", "", "completed", "paid", fulfilment = "pickup", dueAt = "", items = listOf(item("a"), item("gone")), deliveryFeePence = 0, totalPence = 0, reviewed = true)
        assertEquals(mapOf("a" to 2), kitchen.again(old)!!.counts); assertNull(kitchen.again(old.copy(items = listOf(item("gone")))))
        val early = dish("x", 100).copy(bag = Bag("2027-07-01T16:00:00.000Z", "2027-07-01T18:00:00.000Z", 300, 2))
        val late = dish("y", 100).copy(bag = Bag("2027-07-01T17:00:00.000Z", "2027-07-01T19:00:00.000Z", 300, 2))
        assertTrue(basket.takes(dish("b", 300), "k")); assertTrue(!basket.takes(dish("b", 300), "other")); assertTrue(!basket.takes(early, "k"))
        assertEquals("18:00 to 19:00", Basket(kitchen.copy(dishes = listOf(early, late)), mapOf("x" to 1, "y" to 1)).collect!!.times)
    }

    @Test fun dishSuggestionsMatchEveryWordAndStopWhenTheNameIsComplete() {
        val common = listOf("Chicken biryani", "Chicken curry", "Vegetable biryani").map { Listing(it, "", "", "meals", emptyList(), allergensToCheck = emptyList(), questions = emptyList()) }
        fun names(typed: String) = common.matching(typed).map { it.name }
        assertEquals(listOf("Chicken biryani", "Vegetable biryani"), names("Biry")); assertEquals(listOf("Chicken biryani"), names("biryani chick "))
        assertEquals(emptyList<String>(), names("c") + names("chicken curry") + names("pizza"))
    }

    @Test fun stampCardSaysWhatTheBuyerHas() {
        assertEquals("5 completed orders earn 10% off the next one.", StampCard(5, 10).progress)
        assertEquals("2 of 5 stamps. A full card takes 10% off your next order.", StampCard(5, 10, 2).progress)
        assertEquals("Your stamp card is full: 10% off your next order.", StampCard(5, 10, 6).progress)
        assertEquals("until 5 January", Offer("20% off", "2027-01-05").until)
    }

    @Test fun amountsReadTheWaySellersBuyThem() {
        assertEquals(listOf("5 kg", "999.5 g", "1.25 litres", "12"), listOf(measured(5000.0, "g"), measured(999.5, "g"), measured(1250.0, "ml"), measured(12.0, "each")))
        assertEquals(1500.0, toUnits("1,5", Measure.Kg), 0.0)
        assertEquals("Enter amounts like 500 or 1.5.", runCatching { toUnits("NaN", Measure.G) }.exceptionOrNull()?.message)
    }

    @Test fun unansweredAllergensNeverReadAsFree() {
        assertTrue(allergenSummary(emptyMap(), "").startsWith("Not known: celery"))
        val none = allergenNames.associateWith { "does_not_contain" }
        assertEquals("Seller lists none of the 14 allergens.", allergenSummary(none, ""))
        assertEquals("May contain mustard.", allergenSummary(none + ("mustard" to "may_contain"), ""))
        assertEquals("Contains milk. May contain nuts. Almond", allergenSummary(none + mapOf("milk" to "contains", "nuts" to "may_contain"), "Almond"))
    }

    @Test fun lightFixBrightensDarkPhotosWithinLimits() {
        val (gain, offset) = lightFix(IntArray(100) { 20 + it })
        assertEquals(1.5f, gain)
        assertEquals(-31.5f, offset)
        assertTrue(lightFix(IntArray(256) { it }).first < 1.05f)
    }

    @Test fun firstSlotRespectsNoticeAndOpeningDays() {
        val kitchen = Kitchen("k", "", "", "", "", openDays = listOf(6), openFrom = "11:00", openTo = "20:00", noticeHours = 24, offersDelivery = false,
            deliveryRadiusKm = 0.0, deliveryFeePence = 0, minimumOrderPence = 0, reviewCount = 0, following = false, dishes = emptyList())
        fun slot(now: String) = kitchen.firstSlot(ZonedDateTime.parse(now))!!.toInstant().toString()
        assertEquals("2027-01-09T11:00:00Z", slot("2027-01-04T10:00:00Z"))
        assertEquals("2027-01-16T11:00:00Z", slot("2027-01-08T21:00:00Z"))
        assertEquals(listOf("2027-01-09", "2027-01-16"), kitchen.nextDays(java.time.LocalDate.parse("2027-01-09"), 2).map { it.toString() })
    }

    @Test fun locationIsRoundedBeforeItLeavesThePhone() = assertEquals(51.58 to -0.02, rounded(51.58431, -0.02162))
    @Test fun readyFoodAndDeliveryAreMutuallyExclusive() {
        val ready = SearchMode.Any.toggle(SearchMode.Ready)
        assertEquals(SearchMode.Delivery, ready.toggle(SearchMode.Delivery))
        assertEquals(ready, SearchMode.Delivery.toggle(SearchMode.Ready))
        assertEquals(SearchMode.Any, ready.toggle(SearchMode.Ready))
    }

    @Test fun copiedDishRequiresFreshAllergenAnswersAndNewId() {
        val dish = Dish("original", "Cake", "Chocolate", 300, "Flour", mapOf("gluten" to "contains"), "Wheat", 2, true, photoUrl = "/old")
        val draft = dish.duplicateDraft()
        assertEquals("", draft.id)
        assertEquals("", draft.name)
        assertTrue(draft.allergens.isEmpty())
        assertEquals("", draft.allergenDetail)
        assertNull(draft.photoUrl)
        assertEquals("Flour", draft.ingredients)
        assertEquals(300, draft.pricePence)
    }

    @Test fun buyerDaySurvivesMenuRefreshAndRespectsSummerTimeAndNotice() {
        val dish = Dish("a", "Cake", "", 300, "", emptyMap(), "", 2, true)
        val kitchen = Kitchen("k", "", "", "", "", openDays = listOf(6), openFrom = "11:00", openTo = "20:00", noticeHours = 24,
            offersDelivery = false, deliveryRadiusKm = 0.0, deliveryFeePence = 0, minimumOrderPence = 0, reviewCount = 0, following = false, dishes = listOf(dish))
        val basket = Basket(kitchen, mapOf("a" to 1), "2027-07-17").updated(kitchen)!!
        val now = ZonedDateTime.parse("2027-07-02T21:00:00Z")
        assertEquals("2027-07-17T10:00:00Z", kitchen.slotFor(basket.preferredDay, now)!!.toInstant().toString())
        assertEquals(kitchen.firstSlot(now), kitchen.slotFor("2027-07-03", now))
        assertEquals(kitchen.firstSlot(now), kitchen.slotFor("2027-07-18", now))
    }

    @Test fun sellerUrgencyAndPrepUseKitchenDatesAndConfirmedFood() {
        val item = OrderItem("a", "Cake", 2, 300, emptyMap(), "")
        val order = Order("o", "k", "", "accepted", "paid", fulfilment = "pickup", dueAt = "2027-07-01T23:30:00Z",
            items = listOf(item), deliveryFeePence = 0, totalPence = 600, reviewed = false)
        assertEquals("2027-07-02", order.dueDay.toString())
        val placed = order.copy(status = "placed", answerBy = "2027-07-01T22:00:00Z")
        val urgent = placed.copy(answerBy = "2027-07-01T21:00:00Z")
        val orders = listOf(order, placed, urgent, order.copy(status = "cooking"), order.copy(status = "ready"), order.copy(status = "completed"))
        assertEquals(listOf(urgent, placed), orders.byUrgency().take(2))
        assertEquals(listOf("Cake" to 4), orders.prepTotals())
    }

    @Test fun weeklyScheduleAndPackingLabelKeepBuyerDataPrivate() {
        val item = OrderItem("a", "Cake", 2, 300, mapOf("gluten" to "contains"), "Wheat")
        val order = Order("o", "k", "Kitchen", "accepted", "paid", fulfilment = "pickup", dueAt = "2027-07-01T23:30:00Z",
            items = listOf(item), deliveryFeePence = 0, totalPence = 600, reviewed = false,
            buyerName = "Private name", allergyNote = "Private health note", note = "Private message", deliveryAddress = "Private address")
        val week = listOf(order, order.copy(status = "completed"), order.copy(dueAt = "2027-07-08T09:00:00Z")).weekAhead(java.time.LocalDate.parse("2027-07-01"))
        assertEquals(listOf(0, 1, 0, 0, 0, 0, 0), week.map { it.second.size })
        val label = order.packingLabel()
        assertTrue(label.contains("2 × Cake"))
        assertTrue(label.contains("Contains gluten."))
        assertTrue(label.contains("Wheat"))
        assertTrue(!label.contains("Private"))
    }
}
