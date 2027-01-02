package uk.co.nearmade

import java.text.NumberFormat
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.Instant
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.serialization.Serializable

val ukTime: ZoneId = ZoneId.of("Europe/London")

fun pounds(pence: Int): String = NumberFormat.getCurrencyInstance(Locale.UK).format(pence / 100.0)
fun shortTime(iso: String): String = Instant.parse(iso).atZone(ukTime).format(DateTimeFormatter.ofPattern("EEE d MMM, HH:mm", Locale.UK))
fun clock(iso: String): String = Instant.parse(iso).atZone(ukTime).format(DateTimeFormatter.ofPattern("HH:mm"))
fun shortDay(millis: Long): String = Instant.ofEpochMilli(millis).atZone(ukTime).format(DateTimeFormatter.ofPattern("d MMM", Locale.UK))

val allergenNames = listOf(
    "celery", "gluten", "crustaceans", "eggs", "fish", "lupin", "milk", "molluscs", "mustard", "nuts", "peanuts", "sesame", "soya", "sulphites",
)

/** Unanswered allergens are listed as unknown. They must never read as "free from". */
fun allergenSummary(answers: Map<String, String>, detail: String): String {
    val contains = allergenNames.filter { answers[it] == "contains" }
    val may = allergenNames.filter { answers[it] == "may_contain" }
    val unknown = allergenNames.filter { answers[it] !in setOf("contains", "may_contain", "does_not_contain") }
    return listOfNotNull(
        when {
            contains.isNotEmpty() -> "Contains ${contains.joinToString()}."
            unknown.isEmpty() && may.isEmpty() -> "Seller lists none of the 14 allergens."
            else -> null
        },
        unknown.takeIf { it.isNotEmpty() }?.let { "Not known: ${it.joinToString()}." },
        may.takeIf { it.isNotEmpty() }?.let { "May contain ${it.joinToString()}." },
        detail.takeIf { it.isNotBlank() },
    ).joinToString(" ")
}

@Serializable data class Point(val lat: Double, val lng: Double)

val foodTypes = listOf(
    Triple("meals", R.drawable.food_meals, "Meals"), Triple("bakery", R.drawable.food_bakery, "Bakery"), Triple("cakes", R.drawable.food_cakes, "Cakes and pastries"),
    Triple("chaat", R.drawable.food_chaat, "Chaat and snacks"), Triple("party", R.drawable.food_party, "Party orders"),
)
val dietNames = listOf("vegetarian", "vegan", "halal")
fun String.capital(): String = replaceFirstChar(Char::uppercase)

/** A draft the seller checks. It never contains allergen answers. */
@Serializable data class Listing(
    val name: String, val description: String, val ingredients: String, val category: String, val diets: List<String>,
    val pricePence: Int? = null, val portionsPerDay: Int? = null, val allergensToCheck: List<AllergenHint>, val questions: List<String>,
)
@Serializable data class ListingList(val dishes: List<Listing>)
/** Dishes whose name has every word typed so far. None once the name is complete. */
internal fun List<Listing>.matching(typed: String): List<Listing> {
    val words = typed.trim().lowercase().split(" ").filter { it.isNotEmpty() }
    if (typed.trim().length < 2 || any { it.name.equals(typed.trim(), ignoreCase = true) }) return emptyList()
    return filter { dish -> words.all { it in dish.name.lowercase() } }.take(4)
}
@Serializable data class AllergenHint(val allergen: String, val reason: String)

/** Food that is ready to collect today. */
@Serializable data class Bag(val from: String, val until: String, val usualPence: Int, val left: Int) {
    val times: String get() = "${clock(from)} to ${clock(until)}"
}

@Serializable data class Dish(
    val id: String, val name: String, val description: String, val pricePence: Int, val ingredients: String,
    val allergens: Map<String, String>, val allergenDetail: String, val portionsPerDay: Int, val active: Boolean,
    val photoUrl: String? = null, val smallPhotoUrl: String? = null, val category: String = "meals", val diets: List<String> = emptyList(), val bag: Bag? = null,
    val soldOutToday: Boolean = false, val availableFromDay: String? = null,
) {
    val thumbnail: String? get() = smallPhotoUrl ?: photoUrl
    val most: Int get() = bag?.left ?: portionsPerDay
    val dietText: String get() = diets.filterNot { it == "vegetarian" && "vegan" in diets }.joinToString().capital()
}

@Serializable data class Review(val rating: Int, val comment: String)

@Serializable data class Invoice(val month: String, val pence: Int, val status: String, val chargeAt: Long) {
    val monthName: String get() = YearMonth.parse(month).format(DateTimeFormatter.ofPattern("MMMM", Locale.UK))
}
@Serializable data class Link(val url: String)

@Serializable data class Kitchen(
    val id: String, val name: String, val about: String, val cuisine: String, val area: String, val approximateLocation: Point? = null, val distanceKm: Double? = null,
    val openDays: List<Int>, val openFrom: String, val openTo: String, val noticeHours: Int,
    val offersDelivery: Boolean, val deliveryRadiusKm: Double, val deliveryFeePence: Int, val minimumOrderPence: Int,
    val accepts: List<String> = listOf("online"), val payInPersonUpToPence: Int = 0,
    val paused: Boolean = false, val pausedUntilDay: String? = null, val hygieneRating: String? = null, val documentsProvided: Boolean = false, val rating: Double? = null, val reviewCount: Int, val following: Boolean, val dishes: List<Dish>, val reviews: List<Review> = emptyList(),
    val offers: List<Offer> = emptyList(), val stampCard: StampCard? = null,
    // Only sent to the kitchen's owner.
    val sellerOffers: List<SellerOffer> = emptyList(), val inviteCode: String? = null,
    val status: String? = null, val address: String? = null, val postcode: String? = null,
    val documentsExpire: String? = null, val registeredName: String = "", val waitingFor: List<String> = emptyList(), val documents: List<String> = emptyList(),
    val freeOrdersLeft: Int = 0, val owedPence: Int = 0, val owedLimitPence: Int = Int.MAX_VALUE,
    val testMode: Boolean = true, val onlinePaymentsReady: Boolean = false, val commissionCardSaved: Boolean = false, val commissionOverdue: Boolean = false,
    val invoices: List<Invoice> = emptyList(),
    val orderCount: Int = 0, val salesPence: Int = 0, val followerCount: Int = 0, val photoUrl: String? = null, val smallPhotoUrl: String? = null,
) {
    /** A kitchen without its own picture shows its food instead. */
    val bannerUrl: String? get() = smallPhotoUrl ?: dishes.firstNotNullOfOrNull { it.smallPhotoUrl } ?: photoUrl ?: dishes.firstNotNullOfOrNull { it.photoUrl }
    val renewDocuments: Boolean get() = documentsExpire?.let { it <= LocalDate.now(ukTime).plusDays(30).toString() } ?: false
    val days: String get() = weekDays.filter { it.first in openDays }.joinToString { it.second.take(3) }
    val practical: String get() = listOfNotNull(
        distanceKm?.let { "$it km" }, if (offersDelivery) "Pickup or delivery" else "Pickup only",
        rating?.let { "${String.format(Locale.UK, "%.1f", it)} from $reviewCount reviews" },
    ).joinToString()

    /** The menu in parts, ready-now food first. */
    val sections: List<Pair<String, List<Dish>>> get() = (listOf("Ready now" to dishes.filter { it.bag != null }) +
        foodTypes.map { (key, _, label) -> label to dishes.filter { it.bag == null && it.category == key } }).filter { it.second.isNotEmpty() }

    /** The next [count] days this kitchen cooks, from [first]. */
    fun nextDays(first: LocalDate, count: Int): List<LocalDate> = generateSequence(first) { it.plusDays(1) }.take(60).filter { it.dayOfWeek.value % 7 in openDays }.take(count).toList()

    /** The first moment this kitchen can take an order. */
    fun firstSlot(now: ZonedDateTime = ZonedDateTime.now()): ZonedDateTime? {
        val earliest = now.withZoneSameInstant(ukTime).plusHours(noticeHours.toLong()).plusMinutes(5)
        return (0L..60L).firstNotNullOfOrNull { offset ->
            val day = earliest.plusDays(offset)
            val opens = maxOf(day.with(LocalTime.parse(openFrom)), earliest)
            opens.takeIf { day.dayOfWeek.value % 7 in openDays && opens <= day.with(LocalTime.parse(openTo)) }
        }
    }
}

val weekDays = listOf(1 to "Monday", 2 to "Tuesday", 3 to "Wednesday", 4 to "Thursday", 5 to "Friday", 6 to "Saturday", 0 to "Sunday")

@Serializable data class OrderItem(
    val dishId: String, val name: String, val quantity: Int, val pricePence: Int, val allergens: Map<String, String>, val allergenDetail: String,
)
@Serializable data class Pickup(val address: String, val lat: Double, val lng: Double)
@Serializable data class Courier(val lat: Double, val lng: Double, val updatedAt: String)

@Serializable data class Order(
    val id: String, val kitchenId: String, val kitchenName: String, val status: String, val payment: String, val payWith: String = "online", val pin: String? = null, val fulfilment: String, val dueAt: String,
    val items: List<OrderItem>, val deliveryFeePence: Int, val discountPence: Int = 0, val discountLabel: String? = null, val totalPence: Int, val note: String? = null, val allergyNote: String? = null,
    val reason: String? = null, val paymentUrl: String? = null, val pickup: Pickup? = null, val courier: Courier? = null,
    val buyerName: String? = null, val deliveryAddress: String? = null, val reviewed: Boolean, val answerBy: String? = null, val kitchenPhotoUrl: String? = null, val collectFrom: String? = null,
) {
    val time: String get() = collectFrom?.let { "${shortTime(it)} to ${clock(dueAt)}" } ?: shortTime(dueAt)
    val paidInPerson: String? get() = when (payWith) { "cash" -> "in cash"; "card" -> "by card"; else -> null }
    val isOpen: Boolean get() = status !in setOf("completed", "rejected", "cancelled")

    /** How far along the order is, 0 to 1. */
    val progress: Float get() = when (status) {
        "placed" -> .1f; "accepted" -> .25f; "cooking" -> .5f; "ready" -> .8f; "out_for_delivery" -> .9f; "completed" -> 1f; else -> 0f
    }
    val statusText: String get() = when (status) {
        "awaiting_payment" -> if (payWith == "online") "Waiting for payment" else "Waiting for you to confirm"
        "placed" -> "Waiting for the kitchen"
        "accepted" -> "Accepted"
        "cooking" -> "Cooking"
        "ready" -> if (fulfilment == "pickup") "Ready to collect" else "Packed"
        "out_for_delivery" -> "On its way"
        "completed" -> "Completed"
        "rejected" -> "Declined"
        else -> "Cancelled"
    }
    val nextStatus: Pair<String, String>? get() = when (status) {
        "accepted" -> "cooking" to "Start cooking"
        "cooking" -> "ready" to "Mark as ready"
        "ready" -> if (fulfilment == "pickup") "completed" to "Mark as collected" else "out_for_delivery" to "Start delivery"
        "out_for_delivery" -> "completed" to "Mark as delivered"
        else -> null
    }
}

@Serializable data class Update(
    val id: String, val state: String, val title: String, val label: String, val opens: String? = null,
    val orderId: String? = null, val dueAt: String? = null, val amountPence: Int? = null, val payWith: String? = null, val at: Long,
)
@Serializable data class KitchenList(val kitchens: List<Kitchen>, val nextOffset: Int? = null)
@Serializable data class OrderList(val orders: List<Order>)
@Serializable data class UpdateList(val updates: List<Update>)

/** Ready-now food is always for pickup today. */
internal enum class SearchMode { Any, Ready, Delivery;
    fun toggle(choice: SearchMode) = if (this == choice) Any else choice
}

internal fun Kitchen.slotFor(day: String?, now: ZonedDateTime = ZonedDateTime.now(ukTime)): ZonedDateTime? {
    val first = firstSlot(now) ?: return null
    val date = day?.let(LocalDate::parse) ?: return first
    return if (date > first.toLocalDate() && date.dayOfWeek.value % 7 in openDays)
        date.atTime(LocalTime.parse(openFrom)).atZone(ukTime) else first
}

internal val Order.dueDay: LocalDate get() = Instant.parse(dueAt).atZone(ukTime).toLocalDate()
internal fun List<Order>.byUrgency() = sortedWith(compareBy<Order> { it.status != "placed" }
    .thenBy { Instant.parse(it.answerBy ?: it.dueAt) })

/** Only confirmed food still to cook. Keep different dishes with the same name separate. */
internal fun List<Order>.prepTotals() = filter { it.status == "accepted" || it.status == "cooking" }
    .flatMap { it.items }.groupBy { it.dishId to it.name }.map { (dish, items) -> dish.second to items.sumOf { it.quantity } }

internal fun Dish.duplicateDraft() = copy(id = "", name = "", photoUrl = null, smallPhotoUrl = null,
    allergens = emptyMap(), allergenDetail = "", soldOutToday = false, availableFromDay = null)

/** Use the food and allergen snapshot at purchase. Never export buyer details or allergy notes. */
internal fun Order.packingLabel(): String = buildString {
    appendLine("$kitchenName · #${id.take(8)}")
    appendLine("${fulfilment.capital()} · $time")
    for (item in items) {
        appendLine("${item.quantity} × ${item.name}")
        appendLine(allergenSummary(item.allergens, item.allergenDetail))
    }
}.trimEnd()

internal fun List<Order>.weekAhead(start: LocalDate) = (0L..6L).map { offset ->
    val day = start.plusDays(offset)
    day to filter { it.isOpen && it.dueDay == day }
}
