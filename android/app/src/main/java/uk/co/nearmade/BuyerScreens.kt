package uk.co.nearmade

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.DrawableRes
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.PrimaryScrollableTabRow
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

fun Context.openPage(url: String) = CustomTabsIntent.Builder().build().launchUrl(this, url.toUri())
private fun Context.pay(order: Order) { order.paymentUrl?.let { openPage(it) } }
private fun Context.showMap(lat: Double, lng: Double, label: String) {
    val place = "geo:$lat,$lng?q=$lat,$lng(${android.net.Uri.encode(label)})".toUri()
    try { startActivity(Intent(Intent.ACTION_VIEW, place)) }
    catch (e: ActivityNotFoundException) { CustomTabsIntent.Builder().build().launchUrl(this, "https://www.google.com/maps/search/?api=1&query=$lat,$lng".toUri()) }
}

@Composable fun BrowseScreen(icons: @Composable () -> Unit, onKitchen: (String, String?) -> Unit) {
    var postcode by rememberSaveable { mutableStateOf(Session.postcode) }
    var typed by rememberSaveable { mutableStateOf("") }
    val context = LocalContext.current
    // Permission given "only this time" is gone at the next start, so the choice is offered again.
    var nearMe by rememberSaveable { mutableStateOf(Session.nearMe && context.mayLocate()) }
    var here by remember { mutableStateOf<Pair<Double, Double>?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    Problem(problem) { problem = null }
    fun near(on: Boolean) { Session.nearMe = on; nearMe = on; here = null }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        if (allowed) near(true) else problem = "Location is off for Nearmade. Enter a postcode, or turn location on in Settings."
    }
    if (!nearMe && postcode.isEmpty()) return Page(top = 0.dp) {
        item {
            Table(icons)
            Text("Home-cooked food from around the corner", Modifier.padding(top = 24.dp).semantics { heading() }, style = MaterialTheme.typography.displaySmall, fontWeight = FontWeight.ExtraBold)
            Text("Order meals, bakes, cakes, chaat and party food from registered home cooks near you.", Modifier.padding(vertical = 12.dp))
            Button({ ask.launch(Manifest.permission.ACCESS_COARSE_LOCATION) }, Modifier.fillMaxWidth().heightIn(min = 56.dp), shape = wide) { Icon(painterResource(R.drawable.ic_location_on), null); Text("Use my location", Modifier.padding(start = 8.dp), style = MaterialTheme.typography.titleMedium) }
            Text("Or enter a postcode", Modifier.padding(top = 16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
            Field("Your postcode", typed) { typed = it.uppercase() }
            Act("Find kitchens", enabled = typed.isNotBlank(), quiet = true) {
                Session.run("search_kitchens", "postcode" to typed.trim())
                Session.postcode = typed.trim(); postcode = typed.trim()
            }
        }
    }

    var query by rememberSaveable { mutableStateOf("") }
    var onMap by rememberSaveable { mutableStateOf(false) }
    var mode by rememberSaveable { mutableStateOf(SearchMode.Any) }
    val ready = mode == SearchMode.Ready
    val delivers = mode == SearchMode.Delivery
    var day by rememberSaveable { mutableStateOf<String?>(null) }
    var choosingDay by rememberSaveable { mutableStateOf(false) }
    if (choosingDay) ChooseDay(day, 0, 90, { choosingDay = false }) {
        day = it
        if (ready) mode = SearchMode.Any
    }
    var favourites by rememberSaveable { mutableStateOf(false) }
    val token by Session.token.collectAsStateWithLifecycle()
    val onlyFavourites = favourites && token != null
    var avoid by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var type by rememberSaveable { mutableStateOf<String?>(null) }
    var diets by rememberSaveable { mutableStateOf(emptyList<String>()) }
    // New filters start empty. Coming back to the app keeps the list on screen while it reloads, even offline.
    val filterKeys = arrayOf(nearMe, postcode, query, mode, onlyFavourites, avoid, type, diets, day)
    var kitchens by remember(*filterKeys) { mutableStateOf<List<Kitchen>?>(null) }
    var nextOffset by remember(*filterKeys) { mutableStateOf<Int?>(null) }
    suspend fun load(offset: Int) {
        fun filters() = arrayOf("postcode" to postcode.takeIf { !nearMe }, "lat" to here?.first, "lng" to here?.second, "query" to query, "day" to day, "deliveryOnly" to delivers, "readyNow" to ready, "favourites" to onlyFavourites, "radiusKm" to if (onlyFavourites) 50 else 8, "avoidAllergens" to avoid, "category" to type, "diets" to diets)
        val asked = filters()
        val found = Session.call<KitchenList>("search_kitchens", *asked, "offset" to offset)
        if (!asked.contentEquals(filters())) return // the filters changed while this loaded
        kitchens = if (offset == 0) found.kitchens else (kitchens.orEmpty() + found.kitchens).distinctBy { it.id }
        nextOffset = found.nextOffset
    }
    Refresh(*filterKeys) {
        if (query.isNotBlank()) delay(300)
        if (nearMe && here == null) try { here = context.findHere() } catch (e: ApiException) { problem = e.message; near(false); return@Refresh }
        load(0)
    }
    Column {
    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.primaryContainer, RoundedCornerShape(bottomStart = 28.dp, bottomEnd = 28.dp)).statusBarsPadding().padding(20.dp, 8.dp, 20.dp, 16.dp), Arrangement.spacedBy(8.dp)) {
        CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onPrimaryContainer) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Row(Modifier.weight(1f).clip(RoundedCornerShape(12.dp)).clickable(onClickLabel = "Change area") { near(false); Session.postcode = ""; postcode = "" }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                    Title(if (nearMe) "Near you" else "Near $postcode", Modifier.weight(1f, fill = false)); Icon(painterResource(R.drawable.ic_expand_more), null)
                }
                if (BuildConfig.HAS_MAP) RoundButton(if (onMap) R.drawable.ic_list else R.drawable.ic_map, if (onMap) "List" else "Map") { onMap = !onMap }
                icons()
            }
        }
        TextField(query, { query = it }, Modifier.fillMaxWidth(), placeholder = { Text("Dish, cuisine or kitchen") }, leadingIcon = { Icon(painterResource(R.drawable.ic_search), null) }, singleLine = true, shape = wide,
            colors = TextFieldDefaults.colors(focusedContainerColor = MaterialTheme.colorScheme.surfaceContainer, unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainer, focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent))
    }
    val choices: @Composable () -> Unit = {
        Row(Modifier.fillMaxWidth().selectableGroup()) {
            foodTypes.forEach { (key, picture, label) ->
                val on = type == key
                Column(Modifier.weight(1f).clip(RoundedCornerShape(16.dp)).selectable(on) { type = if (on) null else key }.semantics(mergeDescendants = true) { contentDescription = label }.padding(vertical = 4.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Image(painterResource(picture), null, Modifier.size(64.dp).background(if (on) MaterialTheme.colorScheme.primary else Color.Transparent, CircleShape).padding(4.dp))
                    Text(label.substringBefore(' '), Modifier.clearAndSetSemantics {}, color = if (on) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface, fontWeight = if (on) FontWeight.Bold else FontWeight.Medium, maxLines = 1)
                }
            }
        }
        Row(Modifier.edgeToEdge().horizontalScroll(rememberScrollState()).padding(horizontal = 20.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(ready, { mode = mode.toggle(SearchMode.Ready); day = null }, { Text("Ready now · pickup") })
            FilterChip(delivers, { mode = mode.toggle(SearchMode.Delivery) }, { Text("Delivers to me") })
            FilterChip(day != null, { if (day == null) choosingDay = true else day = null },
                { Text(day?.let { "${LocalDate.parse(it).format(DateTimeFormatter.ofPattern("EEE d MMM", Locale.UK))} ×" } ?: "Choose day") })
            if (token != null) FilterChip(favourites, { favourites = !favourites }, { Text("Favourites") })
            dietNames.forEach { name -> FilterChip(name in diets, { diets = if (name in diets) diets - name else diets + name }, { Text(name.capital()) }) }
            allergenNames.forEach { name -> FilterChip(name in avoid, { avoid = if (name in avoid) avoid - name else avoid + name }, { Text("No $name") }) }
        }
    }
    if (onMap) { Column(Modifier.padding(20.dp, 12.dp)) { choices() }; KitchenMap(kitchens.orEmpty(), Modifier.weight(1f)) { onKitchen(it, day) } }
    else Page(top = 12.dp) {
        item { choices() }
        val found = kitchens
        if (found == null) item { KitchenPlaceholder() }
        else if (found.isEmpty() && ready) item { Heading("Nothing is ready right now"); Quiet("Tap the heart on a kitchen to hear when it has food to collect today.") }
        else if (found.isEmpty() && day != null) item { Heading("No matches for $day"); TextButton({ choosingDay = true }) { Text("Try another day") } }
        else if (found.isEmpty() && onlyFavourites) item { Heading("No favourites here yet"); Quiet("Tap the heart on a kitchen to keep it here and get its alerts.") }
        else if (found.isEmpty()) item { Heading("No kitchens match yet"); Quiet("Try another dish, fewer filters or another area.") }
        else items(found.size, { found[it].id }) { index ->
            val k = found[index]
            Column(Modifier.fillMaxWidth().clickable { onKitchen(k.id, day) }.padding(vertical = 14.dp), Arrangement.spacedBy(10.dp)) {
                val todayPhoto = k.dishes.firstOrNull { (it.bag?.left ?: 0) > 0 && it.smallPhotoUrl != null }?.smallPhotoUrl
                FoodPicture(todayPhoto ?: k.bannerUrl, Modifier.fillMaxWidth().height(202.dp), k.dishes.firstOrNull()?.category, 24.dp)
                Column { Text(k.name, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                KitchenHighlights(k)
                Text(k.dishes.take(3).joinToString { it.name }, maxLines = 1, overflow = TextOverflow.Ellipsis, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                KitchenFacts(k, all = false)
                if (!ready && !k.paused && k.dishes.any { it.bag == null }) k.slotFor(day)?.let { Quiet("From ${shortTime(it.toInstant().toString())}, subject to availability") }
            }
        }
        if (found?.isEmpty() == true) item {
            if (query.isNotEmpty() || mode != SearchMode.Any || favourites || day != null || type != null) TextButton({ query = ""; mode = SearchMode.Any; favourites = false; day = null; type = null }) { Text("Show all nearby with my diet and allergen filters") }
            TextButton({ near(false); Session.postcode = ""; postcode = "" }) { Text("Change area") }
        }
        nextOffset?.let { next -> item { Act("Show more kitchens", Modifier.padding(vertical = 14.dp), quiet = true) { load(next) } } }
    }
    }
}

/** The first thing a new buyer sees: a table of food, drawn, because no seller's photo belongs here. */
@Composable private fun KitchenPlaceholder() {
    Column(Modifier.fillMaxWidth().padding(vertical = 14.dp).clearAndSetSemantics { contentDescription = "Loading food" }, Arrangement.spacedBy(12.dp)) {
        Spacer(Modifier.fillMaxWidth().height(202.dp).background(MaterialTheme.colorScheme.secondaryContainer, RoundedCornerShape(24.dp)))
        listOf(0.52f, 0.8f).forEach { width ->
            Spacer(Modifier.fillMaxWidth(width).height(18.dp).background(MaterialTheme.colorScheme.surfaceContainerHighest, CircleShape))
        }
    }
}

@Composable private fun Table(icons: @Composable () -> Unit) = Box(Modifier.edgeToEdge().height(340.dp).clip(RectangleShape).background(MaterialTheme.colorScheme.primaryContainer)) {
    @Composable fun Dish(@DrawableRes picture: Int, size: Dp, at: Alignment, x: Dp, y: Dp) = Image(painterResource(picture), null, Modifier.align(at).offset(x, y).requiredSize(size))
    Dish(R.drawable.food_meals, 290.dp, Alignment.TopEnd, 64.dp, (-30).dp)
    Dish(R.drawable.food_chaat, 190.dp, Alignment.TopStart, (-50).dp, 30.dp)
    Dish(R.drawable.food_cakes, 140.dp, Alignment.BottomStart, 28.dp, 8.dp)
    Dish(R.drawable.food_bakery, 150.dp, Alignment.BottomEnd, (-24).dp, 22.dp)
    Row(Modifier.align(Alignment.TopEnd).statusBarsPadding().padding(horizontal = 20.dp, vertical = 8.dp), Arrangement.spacedBy(8.dp)) { icons() }
}

@Composable fun KitchenScreen(id: String, day: String?, onBack: () -> Unit) {
    var kitchen by remember { mutableStateOf<Kitchen?>(null) }
    var reporting by rememberSaveable { mutableStateOf(false) }
    var report by rememberSaveable { mutableStateOf("") }
    var reportKind by rememberSaveable { mutableStateOf("other") }
    val token by Session.token.collectAsStateWithLifecycle()
    Refresh(id) {
        val latest = Session.call<Kitchen>("get_kitchen", "kitchenId" to id)
        kitchen = latest; Basket.current?.let { if (it.kitchen.id == id) Basket.current = it.updated(latest) }
    }
    val k = kitchen ?: return KitchenPlaceholder()
    var replacing by rememberSaveable { mutableStateOf<String?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val touch = LocalHapticFeedback.current
    Problem(problem) { problem = null }
    val basket = Basket.current?.takeIf { it.kitchen.id == id }
    fun put(dishId: String, count: Int) { Basket.current = (basket ?: Basket(k, emptyMap(), day)).with(dishId, count) }
    replacing?.let { dishId ->
        AlertDialog({ replacing = null }, { TextButton({ Basket.current = Basket(k, mapOf(dishId to 1), day); replacing = null }) { Text("Start new basket") } },
            dismissButton = { TextButton({ replacing = null }) { Text("Keep basket") } },
            title = { Text("Start a new basket?") }, text = { Text(if (basket != null) "Food that is ready now needs its own order." else "Your basket has food from ${Basket.current?.kitchen?.name}. Each order goes to one kitchen.") })
    }
    val sections = k.sections
    // The list is the kitchen, then the tabs, then each section's heading and dishes.
    val starts = sections.runningFold(2) { at, (_, dishes) -> at + 1 + dishes.size }
    val list = rememberLazyListState()
    val tabHeight = with(LocalDensity.current) { 48.dp.roundToPx() }
    var tapped by remember { mutableStateOf<Int?>(null) }
    val dragged by list.interactionSource.collectIsDraggedAsState()
    LaunchedEffect(dragged) { if (dragged) tapped = null }
    val reading by remember(starts) { derivedStateOf {
        val top = list.layoutInfo.visibleItemsInfo.firstOrNull { it.index >= 2 && it.offset + it.size > tabHeight }?.index ?: 2
        starts.indexOfLast { it <= top }.coerceIn(0, maxOf(0, sections.lastIndex))
    } }
    val follow: (Boolean) -> Unit = { scope.launch {
        try {
            Session.run("follow_kitchen", "kitchenId" to id, "follow" to it); kitchen = k.copy(following = it)
            touch.performHapticFeedback(if (it) HapticFeedbackType.ToggleOn else HapticFeedbackType.ToggleOff)
        } catch (e: ApiException) { problem = e.message }
    } }
    Column {
    Spacer(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.primaryContainer).statusBarsPadding())
    Page(list, top = 0.dp) {
        item {
            Box(Modifier.edgeToEdge().background(MaterialTheme.colorScheme.primaryContainer)) {
                FoodPicture(k.bannerUrl, Modifier.fillMaxWidth().height(250.dp), k.dishes.firstOrNull()?.category, 0.dp)
                Row(Modifier.fillMaxWidth().padding(20.dp, 12.dp), Arrangement.SpaceBetween) {
                    RoundButton(R.drawable.ic_arrow_back, "Back", onClick = onBack)
                    if (token != null) RoundButton(if (k.following) R.drawable.ic_favorite else R.drawable.ic_favorite_border, if (k.following) "Remove from favourites" else "Add to favourites and get alerts", MaterialTheme.colorScheme.primary) { follow(!k.following) }
                }
                Spacer(Modifier.align(Alignment.BottomStart).fillMaxWidth().height(28.dp).background(MaterialTheme.colorScheme.background, RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp)))
            }
            Title(k.name); Text(k.cuisine, color = MaterialTheme.colorScheme.onSurfaceVariant)
            KitchenHighlights(k)
            Text(k.about, Modifier.padding(vertical = 12.dp))
            KitchenFacts(k, all = true)
            k.stampCard?.let { Text(it.progress, Modifier.padding(top = 12.dp), fontWeight = FontWeight.Medium) }
            if (sections.isEmpty()) Quiet("No dishes available. Follow this kitchen for updates.")
            Quiet("The seller supplies the ingredients and allergen answers. Cross-contamination is possible.")
            k.hygieneRating?.let { Text("Hygiene rating from the Food Standards Agency: $it", Modifier.padding(top = 14.dp).fillMaxWidth().background(MaterialTheme.colorScheme.secondaryContainer, RoundedCornerShape(14.dp)).padding(14.dp, 10.dp), fontWeight = FontWeight.SemiBold) }
            Spacer(Modifier.height(12.dp))
        }
        stickyHeader {
            val current = (tapped ?: reading).coerceIn(0, maxOf(0, sections.lastIndex))
            if (sections.size > 1) PrimaryScrollableTabRow(current, edgePadding = 0.dp) {
                sections.forEachIndexed { i, (label, _) -> Tab(i == current, { tapped = i; scope.launch { list.animateScrollToItem(starts[i], -tabHeight) } }, Modifier.height(48.dp)) { Text(label) } }
            }
        }
        sections.forEach { (label, dishes) ->
        item(label) { Heading(label) }
        items(dishes.size, { dishes[it].id }) { index ->
            val dish = dishes[index]
            val count = basket?.counts?.get(dish.id) ?: 0
            var details by rememberSaveable { mutableStateOf(false) }
            Row(Modifier.padding(vertical = 14.dp), Arrangement.spacedBy(14.dp)) {
                FoodPicture(dish.thumbnail, Modifier.size(112.dp, 124.dp), dish.category, 22.dp)
                Column(Modifier.weight(1f)) {
                        Row {
                            Text(dish.name, Modifier.weight(1f).padding(top = 4.dp), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                            IconButton({ details = !details }) { Icon(painterResource(R.drawable.ic_info), if (details) "Hide ingredients of ${dish.name}" else "Show ingredients of ${dish.name}", tint = MaterialTheme.colorScheme.onSurfaceVariant) }
                        }
                        dish.bag?.let { Quiet("Usually ${pounds(it.usualPence)}"); Text("Collect today, ${it.times}. ${it.left} left", color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Medium) }
                        if (dish.diets.isNotEmpty()) Text(dish.dietText, color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Medium)
                        Quiet(dish.description)
                AllergenLine(dish.allergens, dish.allergenDetail)
                if (details) Quiet("Ingredients: ${dish.ingredients}")
                FlowRow(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.CenterVertically) {
                    Text(pounds(dish.pricePence), Modifier.padding(end = 8.dp), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                    if (count > 0) Amount(dish.name, count, if (k.paused && dish.bag == null) count else dish.most) { put(dish.id, it) }
                    else if (dish.most == 0) Text("Sold out")
                    else if (k.paused && dish.bag == null) Text("Paused")
                    else Plus("Add ${dish.name} to basket") { if (Basket.current?.takes(dish, id) == false) replacing = dish.id else put(dish.id, 1) }
                }
                }
            }
            HorizontalDivider()
        }
        }
        item {
            if (k.reviews.isNotEmpty()) Heading("Reviews")
            k.reviews.forEach { Text("${it.rating} out of 5", fontWeight = FontWeight.SemiBold); if (it.comment.isNotEmpty()) Text(it.comment) }
            Quiet((if (k.hygieneRating != null) "The local council gives the hygiene rating, and the Food Standards Agency publishes it. " else "") + (if (k.documentsProvided) "The seller has provided registration, hygiene and insurance references. " else "") + "Allergen answers come from the seller, and home kitchens carry a cross-contamination risk.")
            if (token != null) TextButton({ reporting = !reporting }) { Text("Report a problem") }
            if (reporting) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("illness" to "Someone became ill", "allergy" to "Allergy problem", "other" to "Something else").forEach { (kind, label) -> FilterChip(reportKind == kind, { reportKind = kind }, { Text(label) }) }
                }
                Field("What happened?", report, lines = 3) { report = it }
                Act("Send report", enabled = report.isNotBlank(), quiet = true) { Session.run("report_kitchen", "kitchenId" to id, "kind" to reportKind, "reason" to report); report = ""; reporting = false }
            }
        }
    }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun BasketScreen(onBack: () -> Unit, onOrdered: (String) -> Unit) {
    val token by Session.token.collectAsStateWithLifecycle()
    var signingIn by rememberSaveable { mutableStateOf(false) }
    if (signingIn && token == null) return SignedIn("Sign in to order") {}
    val basket = Basket.current ?: return Page { item { Title("Your basket"); Quiet("Your basket is empty."); TextButton(onBack) { Text("Back to the menu") } } }
    val k = basket.kitchen
    val id = k.id
    LaunchedEffect(id) {
        // The basket may be days old. If this fails, ordering still checks everything.
        try { val latest = Session.call<Kitchen>("get_kitchen", "kitchenId" to id); Basket.current = Basket.current?.updated(latest) } catch (_: ApiException) {}
    }
    val context = LocalContext.current
    val first = remember(k, basket.preferredDay) { k.slotFor(basket.preferredDay) }
    var day by rememberSaveable { mutableStateOf((first?.toLocalDate() ?: LocalDate.now(ukTime)).toString()) }
    var time by rememberSaveable { mutableStateOf(first?.format(DateTimeFormatter.ofPattern("HH:mm")) ?: k.openFrom) }
    var picking by rememberSaveable { mutableStateOf(false) }
    var delivery by rememberSaveable { mutableStateOf(false) }
    var address by rememberSaveable { mutableStateOf("") }
    var postcode by rememberSaveable { mutableStateOf(Session.postcode) }
    var allergy by rememberSaveable(id) { mutableStateOf("") }
    var consent by rememberSaveable(id) { mutableStateOf(false) }
    var note by rememberSaveable { mutableStateOf("") }
    var chosenWay by rememberSaveable { mutableStateOf("online") }
    var code by rememberSaveable(id) { mutableStateOf("") }
    var usedCode by rememberSaveable(id) { mutableStateOf<String?>(null) }
    val collect = basket.collect
    fun request() = QuoteRequest(basket, delivery && collect == null && k.offersDelivery, usedCode.takeIf { collect == null }, basket.dueAt(day, time))
    val quote = request()
    var attempt by remember { mutableIntStateOf(0) }
    val revision = attempt
    // Key the result itself, so the previous amount disappears even before the next effect starts.
    var price by remember(quote, token, revision) { mutableStateOf<Price?>(null) }
    var priceProblem by remember(quote, token, revision) { mutableStateOf<String?>(null) }
    LaunchedEffect(quote, token, revision) {
        if (quote.paused || quote.dueAt == null) return@LaunchedEffect
        delay(300)
        try {
            price = Session.call<Price>("price_order", *quote.fields())
        } catch (e: ApiException) {
            priceProblem = e.message ?: "Couldn't update the total."
        } catch (_: kotlinx.serialization.SerializationException) {
            priceProblem = "Couldn't read the total."
        }
    }
    val confirmed = price
    val total = confirmed?.totalPence
    val short = if (collect != null) 0 else k.minimumOrderPence - (confirmed?.subtotalPence ?: basket.subtotalPence)
    val ways = k.accepts.filter { total != null && (it == "online" || total <= k.payInPersonUpToPence) }
    val payWith = if (chosenWay in ways) chosenWay else ways.firstOrNull()
    val voucherPending = quote.needsCodeDecision(code)
    val ready = !voucherPending && quote.canContinue(confirmed) && payWith != null
    Page(footer = {
        Column(Modifier.padding(20.dp, 8.dp)) {
            when {
                quote.paused -> Text("This kitchen has paused advance orders.")
                quote.dueAt == null -> Text("Enter a valid UK time, such as 18:30.")
                voucherPending -> Text("Use or clear your voucher code before continuing.")
                priceProblem != null -> {
                    Text(priceProblem.orEmpty(), color = MaterialTheme.colorScheme.error)
                    TextButton({ attempt++ }) { Text("Retry price check") }
                }
                confirmed == null -> {
                    Text("Updating total…")
                    LinearProgressIndicator(Modifier.fillMaxWidth().padding(vertical = 6.dp))
                }
                payWith == null -> Text("This kitchen can't take this order right now.", Modifier.padding(bottom = 8.dp))
                confirmed.discountPence > 0 -> Text("You save ${pounds(confirmed.discountPence)}", fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
            }
            if (token == null) Button({ signingIn = true }, Modifier.fillMaxWidth().heightIn(min = 56.dp), ready, wide) {
                Text("Sign in to order", Modifier.weight(1f))
                total?.takeUnless { voucherPending }?.let { Text(pounds(it), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold) }
            }
            else Act(if (payWith == "online") "Continue to payment" else "Continue", Modifier.heightIn(min = 56.dp),
                ready && (collect != null || allergy.isBlank() || consent), amount = total?.takeUnless { voucherPending }?.let(::pounds)) {
                if (total == null || quote.needsCodeDecision(code) || quote != request() || Basket.current != basket || token != Session.token.value || revision != attempt) return@Act
                val order = try {
                    Session.call<Order>(
                        "place_order", *quote.fields(), "expectedTotalPence" to total, "payWith" to payWith,
                        "deliveryAddress" to address.takeIf { quote.delivery }, "deliveryPostcode" to postcode.takeIf { quote.delivery },
                        "allergyConsent" to consent.takeIf { collect == null && allergy.isNotBlank() },
                        "allergyNote" to allergy.ifBlank { null }.takeIf { collect == null }, "note" to note.ifBlank { null },
                    )
                } catch (e: ApiException) {
                    if (e.status == 409) attempt++
                    throw e
                }
                Basket.current = null; context.pay(order); onOrdered(order.id)
            }
        }
    }) {
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                RoundButton(R.drawable.ic_arrow_back, "Back", onClick = onBack)
                Column { Title("Your basket"); Quiet("From ${k.name}") }
            }
            basket.dishes.forEach { dish ->
                val count = basket.counts.getValue(dish.id)
                Column(Modifier.padding(vertical = 10.dp)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.CenterVertically) {
                        FoodPicture(dish.thumbnail, Modifier.size(72.dp), dish.category)
                        Column(Modifier.weight(1f)) { Text(dish.name, fontWeight = FontWeight.SemiBold); Text(pounds(dish.pricePence * count)) }
                        Amount(dish.name, count, if (quote.paused) count else dish.most) { Basket.current = basket.with(dish.id, it) }
                    }
                    AllergenLine(dish.allergens, dish.allergenDetail)
                }
                HorizontalDivider()
            }
            PolicyLinks()
            if (short > 0) Text("The minimum order here is ${pounds(k.minimumOrderPence)}. Add ${pounds(short)} more.", Modifier.padding(vertical = 8.dp), fontWeight = FontWeight.Medium)
            if (collect != null) { Heading("When"); Text("Collect today, ${collect.times}", fontWeight = FontWeight.Bold); Quiet("This food is already made and can't be changed or cancelled. Check its allergens before you order. Home kitchens carry a cross-contamination risk.") }
            else {
            if (k.offersDelivery) SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(top = 16.dp)) {
                listOf("Collect", "Deliver, ${pounds(k.deliveryFeePence)}").forEachIndexed { i, label ->
                    SegmentedButton(delivery == (i == 1), { delivery = i == 1 }, SegmentedButtonDefaults.itemShape(i, 2), Modifier.heightIn(min = 48.dp)) { Text(label) }
                }
            }
            if (delivery) { Field("Address", address) { address = it }; Field("Postcode", postcode) { postcode = it.uppercase() } }
            Heading("When")
            val chosen = LocalDate.parse(day)
            Row(Modifier.fillMaxWidth().selectableGroup(), Arrangement.spacedBy(8.dp)) {
                (first?.let { k.nextDays(it.toLocalDate(), 4) } ?: emptyList()).forEach { choice ->
                    val on = choice == chosen
                    Column(Modifier.weight(1f).clip(RoundedCornerShape(18.dp)).background(if (on) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.secondaryContainer).selectable(on, role = Role.RadioButton) { day = choice.toString() }.padding(vertical = 10.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        val ink = if (on) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSecondaryContainer
                        Text(choice.format(DateTimeFormatter.ofPattern("EEE", Locale.UK)), color = ink, fontWeight = FontWeight.Medium)
                        Text(choice.format(DateTimeFormatter.ofPattern("d MMM", Locale.UK)), color = ink, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    }
                }
            }
            TextButton({ picking = true }) { Text("${chosen.format(DateTimeFormatter.ofPattern("EEEE d MMMM", Locale.UK))}. Choose another day") }
            Field("Time, such as 18:30", time) { time = it }
            Quiet("${k.days}, ${k.openFrom} to ${k.openTo} UK time, with ${k.noticeHours} hours' notice.")
            Heading("For the cook")
            Field("Any allergies? (optional)", allergy, lines = 2) { allergy = it; consent = false }
            if (allergy.isNotBlank()) Toggle("I agree to Nearmade storing my allergy note and sharing it with this kitchen for my order.", consent) { consent = it }
            Quiet("The cook must confirm they can meet your allergies before accepting. Home kitchens carry a cross-contamination risk.")
            Field("Note", note, lines = 2) { note = it }
            }
            if (collect == null) {
                Heading("Voucher code")
                Field("Code, if you have one", code) { code = it.uppercase().trim(); if (usedCode != code) usedCode = null }
                Row {
                    if (usedCode == null) TextButton({ usedCode = code }, enabled = code.length >= 3) { Text("Use code") }
                    if (code.isNotBlank()) TextButton({ usedCode = null; code = "" }) { Text("Remove code") }
                }
                confirmed?.codeNote?.let { Text(it, fontWeight = FontWeight.Medium) }
            }
            confirmed?.takeUnless { voucherPending }?.let {
                Heading("Price")
                Line("Food", pounds(it.subtotalPence))
                if (it.deliveryFeePence > 0) Line("Delivery", pounds(it.deliveryFeePence))
                if (it.discountPence > 0) OfferLabel("${it.discountLabel ?: "Discount"} · −${pounds(it.discountPence)}")
                Line("Total", pounds(it.totalPence))
            }
            if (ways.isNotEmpty()) Heading("Pay")
            Column(Modifier.selectableGroup()) {
                ways.forEach { way ->
                    Row(Modifier.fillMaxWidth().selectable(way == payWith, role = Role.RadioButton) { chosenWay = way }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(way == payWith, null); Text(when (way) { "online" -> "Online now"; "cash" -> "In cash to the seller"; else -> "By card to the seller" }, Modifier.padding(start = 12.dp))
                    }
                }
            }
        }
    }
    if (picking) ChooseDay(day, 0, 90, { picking = false }) { day = it }
}

@Composable fun OrdersScreen(onOrder: (String) -> Unit) {
    var orders by remember { mutableStateOf<List<Order>?>(null) }
    Refresh(everySeconds = 15) { orders = Session.call<OrderList>("list_my_orders").orders }
    val list = orders ?: return Waiting()
    Page {
        item { Title("Orders"); if (list.isEmpty()) Quiet("Find a kitchen in Nearby and place your first order.") }
        items(list.size, { list[it].id }) {
            val order = list[it]
            Row(Modifier.fillMaxWidth().clickable { onOrder(order.id) }.padding(vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                FoodPicture(order.kitchenPhotoUrl, Modifier.size(60.dp))
                Column { Text(order.kitchenName, fontWeight = FontWeight.SemiBold); Text(order.statusText); Quiet(order.time) }
            }
        }
    }
}

@Composable fun OrderScreen(id: String, onBasket: () -> Unit) {
    val context = LocalContext.current
    var order by remember { mutableStateOf<Order?>(null) }
    var rating by rememberSaveable { mutableIntStateOf(5) }
    var comment by rememberSaveable { mutableStateOf("") }
    val reload = suspend { order = Session.call("get_order", "orderId" to id) }
    Refresh(id, everySeconds = 8) { reload() }
    val o = order ?: return Waiting()
    Page {
        item {
            Row(Modifier.semantics(mergeDescendants = true) {}, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                FoodPicture(o.kitchenPhotoUrl, Modifier.size(96.dp))
                Column { Title(o.statusText); Text(o.kitchenName); Text(o.time); o.answerBy?.let { Quiet("Answer due by ${shortTime(it)}. No answer cancels the order${if (o.payment == "paid") " and refunds you" else ""}.") } }
            }
            if (o.progress > 0) LinearProgressIndicator({ o.progress }, Modifier.fillMaxWidth().padding(vertical = 16.dp).clearAndSetSemantics {})
            o.reason?.let { Text("From the kitchen: $it") }
            if (o.payment == "refunded") Text("Your payment is being refunded.")
            if (o.paymentUrl != null) Button({ context.pay(o) }, Modifier.fillMaxWidth().padding(top = 16.dp)) { Text(if (o.payWith == "online") "Pay ${pounds(o.totalPence)}" else "Confirm order") }
            o.pin?.let {
                Heading("Your PIN"); Text(it, style = MaterialTheme.typography.headlineLarge)
                Text("Give this to the seller when you have your food." + (o.paidInPerson?.let { how -> " Pay them ${pounds(o.totalPence)} $how." } ?: ""))
            }
            o.courier?.let { Button({ context.showMap(it.lat, it.lng, "Your delivery") }, Modifier.fillMaxWidth().padding(top = 16.dp)) { Text("See your delivery on the map") } }
            o.pickup?.let {
                Heading("Collect from"); Text(it.address)
                OutlinedButton({ context.showMap(it.lat, it.lng, o.kitchenName) }) { Text("Get directions") }
            }
            OrderItems(o)
            if (!o.isOpen && o.collectFrom == null) OrderAgain(o, onBasket)
            if (o.status == "awaiting_payment" || o.status == "placed") Act("Cancel order", quiet = true) { order = Session.call("cancel_order", "orderId" to id) }
            if (o.status == "completed" && !o.reviewed) {
                Heading("How was it?")
                Counter("$rating out of 5", rating, 1..5) { rating = it }
                Field("Tell others about the food", comment, lines = 2) { comment = it }
                Act("Post review") { Session.run("review_order", "orderId" to id, "rating" to rating, "comment" to comment); reload() }
            }
        }
    }
}

/** Fills the basket from an old order, at today's prices. */
@Composable private fun OrderAgain(o: Order, onBasket: () -> Unit) {
    var again by remember { mutableStateOf<Basket?>(null) }
    var gone by remember { mutableStateOf(emptyList<String>()) }
    val start = { Basket.current = again; again = null; onBasket() }
    Act("Order again", quiet = true) {
        val menu = Session.call<Kitchen>("get_kitchen", "kitchenId" to o.kitchenId)
        again = menu.again(o) ?: throw ApiException("None of these dishes are on the menu now.")
        gone = o.items.filter { item -> item.dishId !in again!!.counts }.map { it.name }
        if (gone.isEmpty() && Basket.current == null) start()
    }
    if (again != null) AlertDialog({ again = null }, { TextButton(start) { Text("Start new basket") } }, dismissButton = { TextButton({ again = null }) { Text("Not now") } },
        title = { Text("Start a new basket?") },
        text = { Text(listOfNotNull("This replaces the food in your basket.".takeIf { Basket.current != null }, gone.takeIf { it.isNotEmpty() }?.let { "No longer on the menu: ${it.joinToString()}." }).joinToString(" ")) })
}

@Composable fun OrderItems(o: Order) {
    Heading("Items")
    o.items.forEach { Line("${it.quantity} × ${it.name}", pounds(it.quantity * it.pricePence)); Quiet(allergenSummary(it.allergens, it.allergenDetail)) }
    if (o.deliveryFeePence > 0) Line("Delivery", pounds(o.deliveryFeePence))
    if (o.discountPence > 0) Line(o.discountLabel.orEmpty(), pounds(-o.discountPence))
    Line("Total", pounds(o.totalPence))
    o.allergyNote?.let { Text("Allergies: $it", fontWeight = FontWeight.Bold) }
    o.note?.let { Text("Note: $it") }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun ChooseDay(value: String?, minAhead: Long, maxAhead: Long, close: () -> Unit, choose: (String) -> Unit) {
    val today = LocalDate.now(ukTime)
    val first = today.plusDays(minAhead)
    val last = today.plusDays(maxAhead)
    val start = value?.let(LocalDate::parse)?.coerceIn(first, last) ?: first
    val picker = rememberDatePickerState(start.atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli(),
        selectableDates = object : androidx.compose.material3.SelectableDates {
            override fun isSelectableDate(utcTimeMillis: Long) = Instant.ofEpochMilli(utcTimeMillis).atOffset(ZoneOffset.UTC).toLocalDate() in first..last
        })
    DatePickerDialog(close, {
        TextButton({
            picker.selectedDateMillis?.let { choose(Instant.ofEpochMilli(it).atOffset(ZoneOffset.UTC).toLocalDate().toString()) }
            close()
        }, enabled = picker.selectedDateMillis != null) { Text("Choose day") }
    }, dismissButton = { TextButton(close) { Text("Cancel") } }) { DatePicker(picker) }
}
