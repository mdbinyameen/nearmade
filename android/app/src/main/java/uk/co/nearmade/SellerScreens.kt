package uk.co.nearmade

import android.Manifest
import android.content.Intent
import android.content.Context
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.time.LocalDate
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import java.math.BigDecimal
import kotlinx.coroutines.launch

internal fun pence(text: String): Int = try { BigDecimal(text.trim().removePrefix("£")).movePointRight(2).intValueExact() }
    catch (e: ArithmeticException) { throw ApiException("Enter prices like 8.50.") } catch (e: NumberFormatException) { throw ApiException("Enter prices like 8.50.") }
internal fun price(pence: Int) = BigDecimal(pence).movePointLeft(2).toPlainString()

@Composable private fun EarningsCard(label: String, amount: String, modifier: Modifier) {
    Column(modifier.background(MaterialTheme.colorScheme.secondaryContainer, RoundedCornerShape(16.dp)).padding(12.dp)) {
        Text(amount, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        Text(label, style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable fun SellerScreen(onOrder: (String) -> Unit) {
    var kitchen by remember { mutableStateOf<Kitchen?>(null) }
    var orders by remember { mutableStateOf<List<Order>>(emptyList()) }
    var loaded by remember { mutableStateOf(false) }
    var form by rememberSaveable { mutableStateOf("") } // "settings", "documents", "pantry", "money", "dish:" or "dish:<id>"
    var message by rememberSaveable { mutableStateOf("") }
    var problem by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    Problem(problem) { problem = null }
    val load = suspend {
        try {
            kitchen = Session.call("get_my_kitchen")
            orders = buildList<Order> {
                while (true) {
                    val page = Session.call<OrderList>("list_kitchen_orders", "offset" to size).orders
                    if (page.isEmpty() || page.last().id == lastOrNull()?.id) break
                    addAll(page)
                    if (page.size < 200) break
                }
            }.distinctBy { it.id }.byUrgency()
        } catch (e: ApiException) { if (e.status == 404) kitchen = null else throw e }
        loaded = true
    }
    Refresh(form, everySeconds = 15) { load() }
    if (!loaded) return Waiting()
    val done = { form = "" }
    BackHandler(form.isNotEmpty(), done)
    when {
        form == "history" -> return SellerHistory(done, onOrder)
        form.startsWith("copy:") -> return DishForm(kitchen?.dishes?.find { it.id == form.removePrefix("copy:") }?.duplicateDraft(), done)
        form == "settings" -> return KitchenForm(kitchen, done)
        form == "documents" -> return DocumentsForm(kitchen, done)
        form == "pantry" -> return PantryScreen(done)
        form == "money" -> return MoneyScreen(done)
        form == "offers" -> return OffersScreen(done)
        form == "bag" -> return BagForm(kitchen?.dishes.orEmpty().filter { it.bag == null }, done)
        form.startsWith("dish:") -> return DishForm(kitchen?.dishes?.find { it.id == form.removePrefix("dish:") }, done)
    }
    val k = kitchen ?: return Page {
        item {
            Title("Cook at home? Sell to people nearby.")
            Text("You need council food registration (free), a hygiene certificate and insurance. Our staff review what you send before buyers can see your kitchen.", Modifier.padding(vertical = 12.dp))
            Button({ form = "settings" }) { Text("Set up my kitchen") }
        }
    }
    val context = LocalContext.current
    val today = LocalDate.now(ukTime)
    val week = remember(orders, today) { orders.weekAhead(today) }
    val waitingCount = orders.count { it.status == "placed" }
    var dayIndex by rememberSaveable { mutableIntStateOf(-1) }
    var weekOpen by rememberSaveable { mutableStateOf(false) }
    val (selectedDay, dayOrders) = week[dayIndex.coerceAtLeast(0)]
    val shown = if (dayIndex < 0) orders else dayOrders
    Page {
        item {
            Title(k.name)
            if (k.status == "draft" || k.status == "pending" || k.dishes.none { it.active }) {
                Heading("Kitchen checklist")
                Text("✓ Kitchen details saved")
                if (k.status != "live") Text(if (k.documentsProvided) "✓ Registration details sent" else "Send your registration and documents")
                Text(if (k.dishes.any { it.active }) "✓ Dish on the menu" else "Add a dish or show a hidden one")
                if (!k.testMode && !k.onlinePaymentsReady && "online" in k.accepts) Text("Connect your bank under Getting paid")
            }
            when (k.status) {
                "pending" -> {
                    Text("Your kitchen isn't open to buyers yet. You can add dishes while you wait.")
                    k.waitingFor.forEach { Text(it, Modifier.padding(top = 8.dp), fontWeight = FontWeight.Medium) }
                    OutlinedButton({ form = "documents" }) { Text("Change my documents") }
                }
                "suspended" -> Text("Your kitchen is suspended. Check your notifications.")
                "draft" -> { Text("Your kitchen isn't live yet. Send your documents to start selling."); Button({ form = "documents" }) { Text("Send documents") } }
            }
            if (k.status == "live") {
                if (k.renewDocuments) Button({ form = "documents" }) { Text("Renew your documents") }
                PauseOrders(k, load)
                TextButton({
                    context.shareText("Share my kitchen", "${k.name} · ${BuildConfig.API_URL}/k/${k.id}")
                }) { Text("Share my kitchen") }
            }
            Heading("Orders")
            if (waitingCount > 0) Text("$waitingCount need an answer across all dates", fontWeight = FontWeight.Bold)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(dayIndex < 0, { dayIndex = -1 }, { Text("All open (${orders.size})") })
                FilterChip(dayIndex == 0, { dayIndex = 0 }, { Text("Today (${week.first().second.size})") })
                FilterChip(weekOpen, { weekOpen = !weekOpen; if (!weekOpen) dayIndex = -1 }, { Text("Next 7 days") })
                TextButton({ form = "history" }) { Text("Order history") }
            }
            if (weekOpen) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                week.forEachIndexed { index, (date, rows) ->
                    val label = date.format(DateTimeFormatter.ofPattern("EEE d", Locale.UK))
                    FilterChip(dayIndex == index, { dayIndex = index }, { Text("$label (${rows.size})") })
                }
            }
            if (shown.isEmpty()) Quiet(if (dayIndex >= 0) "Nothing due on $selectedDay." else "No open orders. Share your kitchen to invite orders.")
            if (dayOrders.isNotEmpty()) PackingList(selectedDay, dayOrders, onOrder)
        }
        items(shown.size, { shown[it].id }) {
            val o = shown[it]
            val waiting = o.status == "placed"
            // An order that needs an answer stands out in colour and in words.
            if (waiting) Column(Modifier.padding(vertical = 6.dp).fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(MaterialTheme.colorScheme.primaryContainer).padding(20.dp), Arrangement.spacedBy(6.dp)) {
                CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onPrimaryContainer) {
                    Text("New order", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.ExtraBold)
                    Text(o.answerBy?.let { "Answer by ${shortTime(it)}" } ?: "Needs your answer", fontWeight = FontWeight.Medium)
                    o.items.forEach { i -> Text("${i.quantity} × ${i.name}", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold) }
                    Text("${o.time}. ${pounds(o.totalPence)}")
                    o.allergyNote?.let { Text("Allergy note: $it", fontWeight = FontWeight.Bold) }
                }
                Button({ onOrder(o.id) }, Modifier.fillMaxWidth().padding(top = 6.dp).heightIn(min = 52.dp), shape = wide) { Text("Accept or decline") }
            }
            else Column(Modifier.fillMaxWidth().clickable { onOrder(o.id) }.padding(vertical = 10.dp)) {
                Text(o.time, fontWeight = FontWeight.SemiBold)
                Text(o.items.joinToString { i -> "${i.quantity} × ${i.name}" })
                Quiet(o.statusText)
                if (o.allergyNote != null) Text("Has an allergy note", fontWeight = FontWeight.Bold)
                HorizontalDivider(Modifier.padding(top = 10.dp))
            }
        }
        if (k.status == "live" || k.orderCount > 0) item {
            Heading("All-time sales")
            Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                EarningsCard("Gross sales", pounds(k.salesPence), Modifier.weight(1f))
                EarningsCard("Commission owed", pounds(k.owedPence), Modifier.weight(1f))
            }
            Quiet("${k.orderCount} completed orders · Sales include delivery, before fees and costs.")
            if (k.freeOrdersLeft > 0) Line("Orders left without commission", "${k.freeOrdersLeft}")
            if (k.owedPence >= k.owedLimitPence || k.commissionOverdue) Text("Cash and card orders are paused until this is paid. Online orders still work.")
            TextButton({ form = "money" }) { Text("See monthly profit and costs") }
        }
        item { Heading("Menu") }
        items(k.dishes.size, { k.dishes[it].id }) {
            val dish = k.dishes[it]
            Column(Modifier.padding(vertical = 6.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    FoodPicture(dish.thumbnail, Modifier.size(56.dp), dish.category, 16.dp)
                    Column(Modifier.weight(1f)) {
                        Text(dish.name, fontWeight = FontWeight.Medium); Quiet(if (dish.soldOutToday) "Sold out today" else if (!dish.active) dish.availableFromDay?.let { "Back on $it" } ?: "Hidden" else dish.bag?.let { "${pounds(dish.pricePence)}, ${it.left} left, until ${clock(it.until)}" } ?: pounds(dish.pricePence))
                        if (dish.photoUrl == null && dish.bag == null) Text("Needs a photo", color = MaterialTheme.colorScheme.primary)
                    }
                    if (dish.bag == null) IconButton({ form = "dish:${dish.id}" }) { Icon(painterResource(R.drawable.ic_edit), "Edit ${dish.name}") }
                    IconButton({ scope.launch { try { Session.run("set_dish_active", "dishId" to dish.id, "active" to !dish.active); load() } catch (e: ApiException) { problem = e.message } } }) {
                        Icon(painterResource(if (dish.active) R.drawable.ic_visibility else R.drawable.ic_visibility_off), if (dish.active) "Hide ${dish.name}" else "Show ${dish.name}")
                    }
                }
                if (dish.bag == null) {
                    var choosing by rememberSaveable { mutableStateOf(false) }
                    var date by rememberSaveable { mutableStateOf<String?>(null) }
                    FlowRow {
                        TextButton({ form = "copy:${dish.id}" }) { Text("Duplicate") }
                        if (dish.active) TextButton({
                            scope.launch {
                                try { Session.run("set_dish_active", "dishId" to dish.id, "active" to false, "todayOnly" to true); load() }
                                catch (e: ApiException) { problem = e.message }
                            }
                        }) { Text("Sold out today") }
                        TextButton({ choosing = true }) { Text("Schedule") }
                    }
                    if (choosing) ChooseDay(dish.availableFromDay, 1, 365, { choosing = false }) { date = it }
                    date?.let { day ->
                        Act("Hide until $day", quiet = true) {
                            Session.run("set_dish_active", "dishId" to dish.id, "active" to false, "availableFromDay" to day)
                            date = null
                            load()
                        }
                        TextButton({ date = null }) { Text("Cancel") }
                    }
                }
            }
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button({ form = "dish:" }) { Text("Add a dish") }
                if (k.status == "live" && k.dishes.any { it.bag == null }) OutlinedButton({ form = "bag" }) { Text("Sell food today") }
            }
            FlowRow(Modifier.padding(top = 8.dp), Arrangement.spacedBy(8.dp)) { OutlinedButton({ form = "pantry" }) { Text("Stock and recipes") }; OutlinedButton({ form = "money" }) { Text("Money") }; OutlinedButton({ form = "offers" }) { Text("Offers and rewards") } }
            if (k.status == "live") {
                Heading("Last call")
                Field("Orders close at 6pm today", message) { message = it }
                Act("Send to followers", enabled = message.isNotBlank()) { Session.run("send_last_call", "message" to message); message = "" }
                Quiet("You can send one every 24 hours.")
            }
            if (!k.testMode) GettingPaid(k)
            Line("Followers", "${k.followerCount}")
            TextButton({ form = "settings" }) { Text("Kitchen settings") }
        }
    }
}

/** Bank and card details are typed on Stripe's own pages, never in the app. */
@Composable private fun GettingPaid(k: Kitchen) {
    val context = LocalContext.current
    @Composable fun Open(label: String, action: String) = Act(label, Modifier.padding(bottom = 8.dp), quiet = true) { context.openPage(Session.call<Link>(action).url) }
    @Composable fun Step(done: Boolean, @DrawableRes icon: Int, text: String) = Row(Modifier.padding(vertical = 8.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Icon(painterResource(if (done) R.drawable.ic_check_circle else icon), null); Text(text)
    }
    Heading("Getting paid")
    if ("online" in k.accepts) {
        Step(k.onlinePaymentsReady, R.drawable.ic_account_balance, if (k.onlinePaymentsReady) "Online payments are on" else "Online payments are off")
        if (!k.onlinePaymentsReady) Open("Connect your bank", "set_up_online_payments")
    }
    if (k.accepts.any { it != "online" }) {
        Step(k.commissionCardSaved, R.drawable.ic_credit_card, if (k.commissionCardSaved) "Commission card saved" else "Save a card to take cash")
        Open(if (k.commissionCardSaved) "Change card" else "Save a card", "save_commission_card")
    }
    if (k.owedPence >= 30) Open("Pay ${pounds(k.owedPence)} commission now", "pay_commission")
    k.invoices.forEach {
        Line("${it.monthName} invoice", pounds(it.pence))
        Quiet(if (it.status == "paid") "Paid" else if (k.commissionOverdue) "Overdue" else "Due ${shortDay(it.chargeAt)}")
    }
}

@Composable fun SellerOrderScreen(id: String) {
    val context = LocalContext.current
    var order by remember { mutableStateOf<Order?>(null) }
    var allergyConfirmed by rememberSaveable { mutableStateOf(false) }
    var pin by rememberSaveable { mutableStateOf("") }
    var cancelling by rememberSaveable { mutableStateOf(false) }
    var reason by rememberSaveable { mutableStateOf("") }
    var refused by remember { mutableStateOf(false) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { answers ->
        if (answers[Manifest.permission.ACCESS_COARSE_LOCATION] == true) DeliveryService.start(context, id) else refused = true
    }
    var unavailable by remember(id) { mutableStateOf(false) }
    Refresh(id) {
        try { order = Session.call("get_kitchen_order", "orderId" to id) }
        catch (e: ApiException) { if (e.status == 404) unavailable = true else throw e }
    }
    if (unavailable) return Page { item { Title("Order unavailable"); Quiet("Go back to your kitchen to see your orders.") } }
    val o = order ?: return Waiting()
    val answer: suspend (Boolean) -> Unit = { order = Session.call("respond_to_order", "orderId" to id, "accept" to it, "allergyConfirmed" to allergyConfirmed) }
    Page {
        item {
            Title(if (o.status == "placed") "Needs your answer" else o.statusText)
            o.answerBy?.let { Text("Answer by ${shortTime(it)}, or it is cancelled.", fontWeight = FontWeight.Bold) }
            Line("For", o.buyerName.orEmpty()); Line(if (o.fulfilment == "pickup") "Pickup" else "Delivery", o.time)
            o.deliveryAddress?.let { Text(it) }
            o.paidInPerson?.let { Text(if (o.payment == "due") "Collect ${pounds(o.totalPence)} $it" else "Paid $it", fontWeight = FontWeight.Bold) } ?: if (o.payment == "paid") Text("Paid online") else Unit
            o.reason?.let { Text(it) }
            OrderItems(o)
            if (o.status in listOf("accepted", "cooking", "ready", "out_for_delivery", "completed")) {
                TextButton({ context.shareText("Packing label", o.packingLabel()) }) { Text("Share packing label with allergens") }
            }
            if (o.status == "placed") {
                o.allergyNote?.let { Toggle("I can safely make this for someone with: $it", allergyConfirmed) { on -> allergyConfirmed = on } }
                Act("Accept order", enabled = o.allergyNote == null || allergyConfirmed) { answer(true) }
                Act(if (o.payment == "paid") "Decline and refund" else "Decline", quiet = true) { answer(false) }
            }
            o.nextStatus?.let { (next, label) ->
                val last = next == "completed"
                if (last) Field("Buyer's 4-digit PIN", pin, keyboard = KeyboardType.NumberPassword) { pin = it }
                Act(label, Modifier.padding(top = 16.dp), enabled = !last || pin.isNotBlank()) {
                    order = Session.call("update_order_status", "orderId" to id, "status" to next, "pin" to pin.trim().takeIf { last }); if (last) DeliveryService.stop(context)
                }
                TextButton({ cancelling = !cancelling }) { Text("Cancel this order") }
                if (cancelling) {
                    Text(if (o.payment == "paid") "The buyer gets a full refund. This can't be undone." else "This can't be undone.")
                    Field("Reason for the buyer", reason) { reason = it }
                    Act("Cancel order", enabled = reason.isNotBlank(), quiet = true) { order = Session.call("cancel_accepted_order", "orderId" to id, "reason" to reason); DeliveryService.stop(context) }
                }
            }
            if (o.status == "out_for_delivery") {
                Quiet("Your buyer sees where you are only until you mark this as delivered.")
                OutlinedButton({
                    val location = arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
                    ask.launch(if (android.os.Build.VERSION.SDK_INT >= 33) location + Manifest.permission.POST_NOTIFICATIONS else location)
                }, Modifier.fillMaxWidth()) { Text("Share my location with the buyer") }
            }
        }
    }
    Problem("Turn on location for Nearmade in Settings so the buyer can follow the delivery.".takeIf { refused }) { refused = false }
}

@Composable private fun KitchenForm(k: Kitchen?, done: () -> Unit) {
    var photo by remember { mutableStateOf<ByteArray?>(null) }
    var name by rememberSaveable { mutableStateOf(k?.name.orEmpty()) }
    var cuisine by rememberSaveable { mutableStateOf(k?.cuisine.orEmpty()) }
    var about by rememberSaveable { mutableStateOf(k?.about.orEmpty()) }
    var address by rememberSaveable { mutableStateOf(k?.address.orEmpty()) }
    var postcode by rememberSaveable { mutableStateOf(k?.postcode.orEmpty()) }
    var days by rememberSaveable { mutableStateOf(k?.openDays ?: listOf(6, 0)) }
    var from by rememberSaveable { mutableStateOf(k?.openFrom ?: "11:00") }
    var to by rememberSaveable { mutableStateOf(k?.openTo ?: "20:00") }
    var notice by rememberSaveable { mutableIntStateOf(k?.noticeHours ?: 24) }
    var delivers by rememberSaveable { mutableStateOf(k?.offersDelivery ?: false) }
    var radius by rememberSaveable { mutableIntStateOf(k?.deliveryRadiusKm?.toInt()?.coerceAtLeast(1) ?: 3) }
    var fee by rememberSaveable { mutableStateOf(price(k?.deliveryFeePence ?: 250)) }
    var minimum by rememberSaveable { mutableStateOf(price(k?.minimumOrderPence ?: 0)) }
    var accepts by rememberSaveable { mutableStateOf(k?.accepts ?: listOf("online")) }
    var inPersonLimit by rememberSaveable { mutableStateOf(price(k?.payInPersonUpToPence ?: 5000)) }
    var invite by rememberSaveable { mutableStateOf("") }
    Page {
        item {
            TextButton(done) { Text("Back") }
            Title("Kitchen settings")
            PhotoField("Kitchen picture", k?.photoUrl, photo) { photo = it }
            Field("Kitchen name", name) { name = it }; Field("Type of food", cuisine) { cuisine = it }; Field("About your cooking", about, lines = 3) { about = it }
            Field("Address", address) { address = it }; Field("Postcode", postcode) { postcode = it.uppercase() }
            Quiet("Buyers see only your rough area until you accept their order. Moving needs a new document check.")
            Heading("Opening days")
            weekDays.forEach { (day, label) -> Toggle(label, day in days) { days = if (it) days + day else days - day } }
            Field("Open from", from) { from = it }; Field("Open until", to) { to = it }
            Counter("Order $notice hours ahead", notice, 0..720, 6) { notice = it }
            Heading("Orders")
            Field("Minimum order in pounds", minimum, keyboard = KeyboardType.Decimal) { minimum = it }
            Toggle("I deliver", delivers) { delivers = it }
            if (delivers) { Counter("Within $radius km", radius, 1..30) { radius = it }; Field("Delivery fee in pounds", fee, keyboard = KeyboardType.Decimal) { fee = it } }
            Heading("How buyers can pay")
            listOf("online" to "Online in the app", "card" to "Card, on your own machine", "cash" to "Cash").forEach { (way, label) -> Toggle(label, way in accepts) { accepts = if (it) accepts + way else accepts - way } }
            if (accepts.any { it != "online" }) Field("Largest cash or card order in pounds", inPersonLimit, keyboard = KeyboardType.Decimal) { inPersonLimit = it }
            Quiet("You owe us the commission on cash and card orders. At £50 owed, buyers can only pay online until it's paid.")
            if (k == null) { Field("Invite code from another cook, if you have one", invite) { invite = it.uppercase().trim() }; Quiet("They get 10 more orders without commission when you complete your first order.") }
            Act("Save kitchen", enabled = accepts.isNotEmpty()) {
                Session.run(
                    "save_kitchen", "name" to name, "about" to about, "cuisine" to cuisine, "address" to address, "postcode" to postcode, "openDays" to days,
                    "openFrom" to from, "openTo" to to, "noticeHours" to notice, "offersDelivery" to delivers, "deliveryRadiusKm" to if (delivers) radius else 0,
                    "deliveryFeePence" to if (delivers) pence(fee) else 0, "minimumOrderPence" to pence(minimum), "accepts" to accepts, "payInPersonUpToPence" to pence(inPersonLimit), "photo" to photo?.base64(),
                    "inviteCode" to invite.ifBlank { null },
                )
                done()
            }
        }
    }
}

@Composable private fun DocumentsForm(k: Kitchen?, done: () -> Unit) {
    var registeredName by rememberSaveable { mutableStateOf(k?.registeredName.orEmpty()) }
    var hygienePhoto by remember { mutableStateOf<ByteArray?>(null) }
    var insurancePhoto by remember { mutableStateOf<ByteArray?>(null) }
    val sent = k?.documents.orEmpty()
    var registration by rememberSaveable { mutableStateOf("") }
    var hygiene by rememberSaveable { mutableStateOf("") }
    var insurance by rememberSaveable { mutableStateOf("") }
    var expires by rememberSaveable { mutableStateOf("") }
    var agreed by rememberSaveable { mutableStateOf(false) }
    Page {
        item {
            TextButton(done) { Text("Back") }
            Title("Your documents")
            Field("Council registration reference", registration) { registration = it }
            Quiet("Register with your council at least 28 days before you start trading. It's free.")
            Field("Name on that registration, if different", registeredName) { registeredName = it }
            Quiet("We look for this name on the Food Standards Agency's public list and show buyers the rating.")
            Field("Hygiene certificate number", hygiene) { hygiene = it }
            PhotoField("Hygiene certificate", null, hygienePhoto, polish = false) { hygienePhoto = it }
            if (hygienePhoto == null && "hygiene" in sent) Quiet("Already sent. Add a photo only if it changed.")
            Field("Insurance policy number", insurance) { insurance = it }
            PhotoField("Insurance", null, insurancePhoto, polish = false) { insurancePhoto = it }
            if (insurancePhoto == null && "insurance" in sent) Quiet("Already sent. Add a photo only if it changed.")
            Quiet("Only you and our staff can use these photos.")
            Field("First one expires, such as 2027-06-30", expires) { expires = it }
            Toggle("I run this food business. I'm registered with my council and insured. I'm responsible for food safety and for my allergen answers.", agreed) { agreed = it }
            Act("Send for checking", enabled = agreed && (hygienePhoto != null || "hygiene" in sent) && (insurancePhoto != null || "insurance" in sent) && listOf(registration, hygiene, insurance, expires).all { it.isNotBlank() }) {
                listOf("hygiene" to hygienePhoto, "insurance" to insurancePhoto).forEach { (kind, photo) -> if (photo != null) Session.run("save_kitchen_document", "kind" to kind, "photo" to photo.base64()) }
                Session.run("submit_kitchen_documents", "registeredName" to registeredName, "registrationRef" to registration, "hygieneCertificateRef" to hygiene, "insuranceRef" to insurance, "documentsExpire" to expires.trim(), "sellerIsResponsible" to true)
                done()
            }
        }
    }
}

@Composable private fun DishForm(dish: Dish?, done: () -> Unit) {
    var photo by remember { mutableStateOf<ByteArray?>(null) }
    var notes by rememberSaveable { mutableStateOf("") }
    var type by rememberSaveable { mutableStateOf(dish?.category ?: "meals") }
    var diets by rememberSaveable { mutableStateOf(dish?.diets ?: emptyList()) }
    var hints by rememberSaveable { mutableStateOf(emptyMap<String, String>()) }
    var questions by rememberSaveable { mutableStateOf<List<String>?>(null) } // Null until there is a draft.
    var listingChecked by rememberSaveable { mutableStateOf(false) }
    var name by rememberSaveable { mutableStateOf(dish?.name.orEmpty()) }
    var about by rememberSaveable { mutableStateOf(dish?.description.orEmpty()) }
    var cost by rememberSaveable { mutableStateOf(dish?.let { price(it.pricePence) }.orEmpty()) }
    var portions by rememberSaveable { mutableIntStateOf(dish?.portionsPerDay ?: 10) }
    var ingredients by rememberSaveable { mutableStateOf(dish?.ingredients.orEmpty()) }
    var answers by rememberSaveable { mutableStateOf(dish?.allergens ?: emptyMap()) }
    var detail by rememberSaveable { mutableStateOf(dish?.allergenDetail.orEmpty()) }
    var noneConfirmed by rememberSaveable { mutableStateOf(false) }
    val unanswered = allergenNames.count { it !in answers }
    var common by remember { mutableStateOf(emptyList<Listing>()) }
    // Only a shortcut, so the form works without it.
    LaunchedEffect(Unit) { if (dish == null) try { common = Session.call<ListingList>("list_common_dishes").dishes } catch (_: ApiException) {} }
    val fill = { made: Listing ->
        name = made.name; about = made.description; ingredients = made.ingredients; type = made.category; diets = made.diets
        made.pricePence?.let { cost = price(it) }; made.portionsPerDay?.let { portions = it }
        answers = emptyMap(); noneConfirmed = false; listingChecked = false
        hints = made.allergensToCheck.associate { it.allergen to it.reason }; questions = made.questions
    }
    val allClear = unanswered == 0 && answers.values.all { it == "does_not_contain" }
    Page {
        item {
            TextButton(done) { Text("Back") }
            Title(if (dish?.id.isNullOrEmpty()) "Add a dish" else "Edit dish")
            if (dish?.id == "") Quiet("Give this copy a name, add a photo and answer all 14 allergens again.")
            PhotoField("Dish photo", dish?.photoUrl, photo) { photo = it }
            Heading("Quick start")
            Field("What it is, the price and how many you make", notes, lines = 2) { notes = it }
            Act("Write the listing for me", enabled = photo != null || notes.isNotBlank()) {
                fill(Session.call<Listing>("draft_dish", "photo" to photo?.base64(), "notes" to notes.trim().ifEmpty { null }))
            }
            Quiet("Your photo and words go to Claude, an AI service, which drafts the form below. You check it, and you answer the allergens.")
            Heading("Details")
            Field("Dish name", name) { name = it }
            val matches = common.matching(name)
            if (matches.isNotEmpty()) {
                Quiet("Tap one to fill in the form with its usual ingredients. You then correct them and answer the allergens.")
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) { matches.forEach { AssistChip({ fill(it) }, { Text(it.name) }) } }
            }
            Field("Description", about, lines = 2) { about = it }
            Field("Price in pounds", cost, keyboard = KeyboardType.Decimal) { cost = it }
            Counter("$portions portions a day", portions, 1..1000) { portions = it }
            // A changed recipe makes the old allergen answers unreliable, so they are cleared.
            Field("All ingredients", ingredients, lines = 3) { if (it != ingredients) { ingredients = it; answers = emptyMap(); noneConfirmed = false } }
            questions?.let { asked ->
                asked.forEach { Text(it, Modifier.padding(vertical = 4.dp)) }
                Toggle("The ingredients above are complete and correct", listingChecked) { listingChecked = it }
            }
            Heading("Food type")
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) { foodTypes.forEach { (key, _, label) -> FilterChip(type == key, { type = key }, { Text(label) }) } }
            Heading("Suitable for")
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                dietNames.forEach { diet -> FilterChip(diet in diets, { diets = if (diet in diets) diets - diet else diets + diet }, { Text(diet.capital()) }) }
            }
            Quiet("Buyers filter by these. Only choose what you can stand behind.")
            Heading("Allergens")
            Quiet(if (unanswered > 0) "$unanswered still to answer." else "Name each cereal and nut below, for example wheat or almond.")
        }
        items(allergenNames.size, { allergenNames[it] }) {
            val allergen = allergenNames[it]
            Text(allergen.capital(), Modifier.padding(top = 8.dp), fontWeight = FontWeight.Medium)
            hints[allergen]?.let { Quiet("Check: $it") }
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf("contains" to "Contains", "may_contain" to "May contain", "does_not_contain" to "None").forEach { (value, label) ->
                    FilterChip(answers[allergen] == value, { answers = answers + (allergen to value) }, { Text(label) })
                }
            }
        }
        item {
            Field("Which cereals or nuts?", detail) { detail = it }
            if (allClear) Toggle("I've checked: this dish has none of the 14 allergens", noneConfirmed) { noneConfirmed = it }
            Act("Save dish", enabled = unanswered == 0 && (!allClear || noneConfirmed) && (questions == null || listingChecked)) {
                Session.run(
                    "save_dish", "dishId" to dish?.id?.ifEmpty { null }, "name" to name, "description" to about, "pricePence" to pence(cost), "ingredients" to ingredients,
                    "allergens" to answers, "allergenDetail" to detail, "noAllergensConfirmed" to noneConfirmed, "portionsPerDay" to portions,
                    "category" to type, "diets" to diets, "photo" to photo?.base64(),
                )
                done()
            }
        }
    }
}

@Composable private fun PauseOrders(k: Kitchen, reload: suspend () -> Unit) {
    var picking by rememberSaveable { mutableStateOf(false) }
    var back by rememberSaveable { mutableStateOf<String?>(null) }
    if (k.paused) Text(k.pausedUntilDay?.let { "New orders paused until $it" } ?: "New orders paused", fontWeight = FontWeight.Bold)
    Act(if (k.paused) "Take orders again" else "Busy? Stop new orders today", quiet = !k.paused) {
        Session.run("pause_orders", "paused" to !k.paused)
        back = null
        reload()
    }
    TextButton({ picking = true }) { Text("Holiday · choose first day back") }
    if (picking) ChooseDay(back ?: k.pausedUntilDay, 1, 365, { picking = false }) { back = it }
    back?.let { day ->
        Quiet("Existing orders still need to be fulfilled.")
        Act("Pause new orders until $day") {
            Session.run("pause_orders", "paused" to true, "untilDay" to day)
            back = null
            reload()
        }
        TextButton({ back = null }) { Text("Cancel") }
    }
}

@Composable private fun PackingList(day: LocalDate, today: List<Order>, onOrder: (String) -> Unit) {
    val context = LocalContext.current
    var show by rememberSaveable(day) { mutableStateOf(false) }
    val confirmed = today.filter { it.status in listOf("accepted", "cooking", "ready") }
    if (confirmed.isEmpty()) return
    TextButton({ show = !show }) { Text(if (show) "Hide prep and packing" else "Prep and packing · $day") }
    if (!show) return
    val prep = confirmed.prepTotals()
    if (prep.isNotEmpty()) {
        Heading("To cook or cooking")
        prep.forEach { (name, count) -> Line(name, "× $count") }
        TextButton({ context.shareText("Prep list", prep.joinToString("\n", "Prep · $day\n") { (name, count) -> "$count × $name" }) }) { Text("Share prep list") }
    }
    Heading("Packing by order")
    confirmed.sortedBy { it.dueAt }.forEach { o ->
        Column(Modifier.fillMaxWidth().clickable { onOrder(o.id) }.padding(vertical = 8.dp)) {
            Text("${o.time} · ${o.fulfilment.capital()} · ${o.buyerName.orEmpty()}", fontWeight = FontWeight.Bold)
            Quiet(o.statusText)
            o.allergyNote?.let { Text("Allergies: $it", fontWeight = FontWeight.Bold) }
            o.note?.let { Text(it) }
            o.items.forEach { Text("${it.quantity} × ${it.name}") }
        }
        HorizontalDivider()
    }
}

@Composable private fun SellerHistory(done: () -> Unit, onOrder: (String) -> Unit) {
    var orders by remember { mutableStateOf<List<Order>?>(null) }
    var offset by remember { mutableIntStateOf(0) }
    var more by remember { mutableStateOf(false) }
    suspend fun load(start: Int) {
        val page = Session.call<OrderList>("list_kitchen_orders", "includeFinished" to true, "offset" to start).orders
        orders = (orders.orEmpty().take(start) + page).distinctBy { it.id }
        offset = start + page.size
        more = page.size == 200
    }
    Refresh { load(0) }
    Page {
        item {
            TextButton(done) { Text("Back to kitchen") }
            Title("Order history")
            Quiet("All orders, latest due date first")
        }
        val rows = orders
        if (rows == null) item { Waiting() }
        else if (rows.isEmpty()) item { Quiet("Your orders will appear here.") }
        else items(rows.size, { rows[it].id }) {
            val order = rows[it]
            Column(Modifier.fillMaxWidth().clickable { onOrder(order.id) }.padding(vertical = 12.dp)) {
                Line(order.time, pounds(order.totalPence))
                Text(listOfNotNull(order.buyerName, order.statusText).joinToString(" · "))
                Quiet(order.items.joinToString { item -> "${item.quantity} × ${item.name}" })
            }
            HorizontalDivider()
        }
        if (more) item { Act("Show older orders", quiet = true) { load(offset) } }
    }
}

internal fun Context.shareText(title: String, text: String) {
    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
    startActivity(Intent.createChooser(send, title))
}
