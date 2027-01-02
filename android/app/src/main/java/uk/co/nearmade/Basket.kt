package uk.co.nearmade

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.serialization.Serializable

/** Food from one kitchen, because each order goes to one kitchen. */
@Serializable data class Basket(val kitchen: Kitchen, val counts: Map<String, Int>, val preferredDay: String? = null) {
    val dishes: List<Dish> get() = kitchen.dishes.filter { it.id in counts }
    val size: Int get() = counts.values.sum()
    val subtotalPence: Int get() = dishes.sumOf { it.pricePence * counts.getValue(it.id) }

    /** What the server needs to price or place this order. */
    val ordered: List<Map<String, Any>> get() = counts.map { (dishId, count) -> mapOf("dishId" to dishId, "quantity" to count) }

    /** When ready-now food can be collected. Null for food ordered ahead. */
    val collect: Bag? get() = dishes.mapNotNull { it.bag }.takeIf { it.isNotEmpty() }?.let { bags -> bags[0].copy(from = bags.maxOf { it.from }, until = bags.minOf { it.until }) }

    /** Ready-now food and food ordered ahead need separate orders. */
    fun takes(dish: Dish, kitchenId: String): Boolean = kitchen.id == kitchenId && dishes.all { (it.bag == null) == (dish.bag == null) }

    fun with(dishId: String, count: Int): Basket? = copy(counts = if (count == 0) counts - dishId else counts + (dishId to count)).takeIf { it.counts.isNotEmpty() }

    /** Takes new prices and drops dishes that have left the menu. */
    fun updated(latest: Kitchen): Basket? = copy(kitchen = latest, counts = counts.filterKeys { id -> latest.dishes.any { it.id == id } }).takeIf { it.counts.isNotEmpty() }

    companion object {
        private var kept by mutableStateOf<Basket?>(null)
        var current: Basket?
            get() = kept
            set(value) { kept = value; Session.basket = value }

        fun start() { kept = Session.basket }
    }
}

/** The parts of an old order that are still on this menu. Null when nothing is. */
fun Kitchen.again(old: Order): Basket? = Basket(this, old.items.filter { item -> dishes.any { it.id == item.dishId && it.bag == null } }.associate { it.dishId to it.quantity }).takeIf { it.counts.isNotEmpty() }

/** Read the buyer's time once for both the quote and the order. A UK clock change can skip an hour. */
internal fun Basket.dueAt(day: String, time: String): String? {
    collect?.let { return it.until }
    return try {
        val local = java.time.LocalDate.parse(day).atTime(java.time.LocalTime.parse(time.trim()))
        local.atZone(ukTime).takeIf { it.toLocalDateTime() == local }?.toInstant()?.toString()
    } catch (_: java.time.format.DateTimeParseException) { null }
}

/** Everything that can change a quote. Never reuse a quote from another selection. */
internal data class QuoteRequest(val basket: Basket, val delivery: Boolean, val code: String?, val dueAt: String?) {
    val paused get() = basket.kitchen.paused && basket.collect == null
    val fulfilment get() = if (delivery) "delivery" else "pickup"
    fun fields() = arrayOf("kitchenId" to basket.kitchen.id, "items" to basket.ordered, "fulfilment" to fulfilment, "code" to code, "dueAt" to dueAt)
    fun needsCodeDecision(typed: String) = basket.collect == null && typed.isNotBlank() && typed != code
    fun canContinue(price: Price?): Boolean = !paused && dueAt != null && price != null &&
        (basket.collect != null || price.subtotalPence >= basket.kitchen.minimumOrderPence)
}
