package uk.co.nearmade

import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale
import kotlinx.coroutines.launch

/** Headings only. Body text keeps the phone's own font. */
@OptIn(ExperimentalTextApi::class)
private val headings = FontFamily(listOf(FontWeight.Normal, FontWeight.Bold, FontWeight.ExtraBold).map { Font(R.font.bricolage_grotesque, it, variationSettings = FontVariation.Settings(it, FontStyle.Normal)) })

/** A step smaller than the Android defaults, so more food fits on a screen. Sizes still follow the phone's text setting. */
private val smaller = Typography().run {
    fun TextStyle.of(size: Int, line: Int) = copy(fontSize = size.sp, lineHeight = line.sp, letterSpacing = 0.sp)
    copy(
        displaySmall = displaySmall.of(34, 37).copy(fontFamily = headings), headlineLarge = headlineLarge.of(30, 34).copy(fontFamily = headings), headlineMedium = headlineMedium.of(26, 30).copy(fontFamily = headings),
        titleLarge = titleLarge.of(19, 24).copy(fontFamily = headings), titleMedium = titleMedium.of(15, 20), bodyLarge = bodyLarge.of(15, 21), bodyMedium = bodyMedium.of(15, 21), labelLarge = labelLarge.of(14, 20),
    )
}

@Composable fun NearmadeTheme(content: @Composable () -> Unit) = MaterialTheme(
    colorScheme = if (isSystemInDarkTheme()) darkColorScheme(
        primary = Color(0xFFF5A3C0), onPrimary = Color(0xFF4A0522), primaryContainer = Color(0xFF5A3F00), onPrimaryContainer = Color(0xFFFFE08A),
        secondaryContainer = Color(0xFF432A35), onSecondaryContainer = Color(0xFFFFE3D3),
        background = Color(0xFF1E0F16), onBackground = Color(0xFFFBEAE2), surface = Color(0xFF1E0F16), onSurface = Color(0xFFFBEAE2),
        surfaceVariant = Color(0xFF432A35), onSurfaceVariant = Color(0xFFD9BEC4), outline = Color(0xFFA48791), outlineVariant = Color(0xFF4A2F3A),
        surfaceContainerLow = Color(0xFF261520), surfaceContainer = Color(0xFF2A1720), surfaceContainerHigh = Color(0xFF35202A), surfaceContainerHighest = Color(0xFF402934),
    ) else lightColorScheme(
        primary = Color(0xFF8A1446), onPrimary = Color.White, primaryContainer = Color(0xFFFFC42E), onPrimaryContainer = Color(0xFF2B0F1C),
        secondaryContainer = Color(0xFFFFDFCC), onSecondaryContainer = Color(0xFF2B0F1C),
        background = Color(0xFFFFF1E9), onBackground = Color(0xFF2B0F1C), surface = Color(0xFFFFF1E9), onSurface = Color(0xFF2B0F1C),
        surfaceVariant = Color(0xFFFFDFCC), onSurfaceVariant = Color(0xFF6B5360), outline = Color(0xFF8F6E7E), outlineVariant = Color(0xFFDDB39D),
        surfaceContainerLow = Color(0xFFFFF8F4), surfaceContainer = Color.White, surfaceContainerHigh = Color(0xFFFFF8F4), surfaceContainerHighest = Color(0xFFFFE8DB),
    ),
    typography = smaller,
    content = content,
)

@Composable fun Title(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier.semantics { heading() }, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.ExtraBold)

@Composable fun Heading(text: String) =
    Text(text, Modifier.padding(top = 20.dp, bottom = 4.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)

@Composable fun Quiet(text: String) = Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable fun Line(label: String, value: String) = Row(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
    Text(label, Modifier.weight(1f)); Text(value, fontWeight = FontWeight.Medium)
}

@Composable fun Field(
    label: String, value: String, modifier: Modifier = Modifier, lines: Int = 1, keyboard: KeyboardType = KeyboardType.Text, onChange: (String) -> Unit,
) = OutlinedTextField(
    value, onChange, modifier.fillMaxWidth().padding(vertical = 4.dp), label = { Text(label) }, singleLine = lines == 1, minLines = lines,
    keyboardOptions = KeyboardOptions(keyboardType = keyboard),
    visualTransformation = if (keyboard == KeyboardType.Password || keyboard == KeyboardType.NumberPassword) PasswordVisualTransformation() else VisualTransformation.None,
)

@Composable fun Toggle(label: String, on: Boolean, onChange: (Boolean) -> Unit) = Row(
    LocalHapticFeedback.current.let { touch ->
        Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(on, role = Role.Switch) { touch.performHapticFeedback(if (it) HapticFeedbackType.ToggleOn else HapticFeedbackType.ToggleOff); onChange(it) }
    }, verticalAlignment = Alignment.CenterVertically,
) { Text(label, Modifier.weight(1f).padding(end = 12.dp)); Switch(on, null) }

@Composable fun Counter(label: String, value: Int, range: IntRange, step: Int = 1, onChange: (Int) -> Unit) = Row(verticalAlignment = Alignment.CenterVertically) {
    Text(label, Modifier.weight(1f))
    Sign(R.drawable.ic_remove, "Less", value > range.first) { onChange((value - step).coerceIn(range)) }
    Sign(R.drawable.ic_add, "More", value < range.last) { onChange((value + step).coerceIn(range)) }
}

/** Minus, how many, plus. */
@Composable fun Amount(name: String, count: Int, most: Int, onChange: (Int) -> Unit) = Row(Modifier.background(MaterialTheme.colorScheme.secondaryContainer, CircleShape), verticalAlignment = Alignment.CenterVertically) {
    Sign(if (count == 1) R.drawable.ic_delete else R.drawable.ic_remove, if (count == 1) "Remove $name" else "One less $name", true) { onChange(count - 1) }
    Text("$count", Modifier.widthIn(min = 28.dp).semantics { contentDescription = "$count in basket"; liveRegion = LiveRegionMode.Polite }, textAlign = TextAlign.Center, style = MaterialTheme.typography.titleLarge)
    Plus("One more $name", count < most) { onChange(count + 1) }
}

@Composable fun Plus(meaning: String, enabled: Boolean = true, onClick: () -> Unit) = LocalHapticFeedback.current.let { touch ->
    FilledIconButton({ touch.performHapticFeedback(HapticFeedbackType.SegmentTick); onClick() }, Modifier.size(48.dp), enabled) { Icon(painterResource(R.drawable.ic_add), meaning) }
}

@Composable private fun Sign(@DrawableRes sign: Int, meaning: String, enabled: Boolean, onClick: () -> Unit) =
    LocalHapticFeedback.current.let { touch ->
        FilledTonalIconButton({ touch.performHapticFeedback(HapticFeedbackType.SegmentTick); onClick() }, Modifier.size(48.dp), enabled) { Icon(painterResource(sign), meaning) }
    }

/** A picture and a few words. Screen readers hear [meaning]. */
@Composable fun Fact(@DrawableRes icon: Int, text: String, meaning: String = text) = Row(
    Modifier.clearAndSetSemantics { contentDescription = meaning },
    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp),
) { Icon(painterResource(icon), null, Modifier.size(18.dp)); Text(text, style = MaterialTheme.typography.labelLarge) }

@Composable fun OfferLabel(text: String) = Row(
    Modifier.background(MaterialTheme.colorScheme.primaryContainer, RoundedCornerShape(12.dp)).padding(10.dp, 6.dp),
    horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically,
) {
    Icon(painterResource(R.drawable.ic_sell), null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onPrimaryContainer)
    Text(text, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onPrimaryContainer)
}

@Composable fun KitchenHighlights(k: Kitchen) {
    FlowRow(Modifier.fillMaxWidth().padding(vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        k.rating?.let {
            Fact(R.drawable.ic_star, "${String.format(Locale.UK, "%.1f", it)} · ${k.reviewCount} ${if (k.reviewCount == 1) "review" else "reviews"}")
        } ?: Text("No reviews yet", style = MaterialTheme.typography.labelLarge)
        k.hygieneRating?.let { Fact(R.drawable.ic_restaurant, "Food hygiene · $it", "Hygiene rating from the Food Standards Agency: $it") }
    }
    k.dishes.firstOrNull { (it.bag?.left ?: 0) > 0 }?.let { dish ->
        Text("Collect today · ${dish.bag!!.times}\n${dish.name} · ${pounds(dish.pricePence)}",
            Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.secondaryContainer, RoundedCornerShape(14.dp)).padding(12.dp, 8.dp),
            color = MaterialTheme.colorScheme.onSecondaryContainer, fontWeight = FontWeight.Bold)
    }
}

@Composable fun KitchenFacts(k: Kitchen, all: Boolean) = FlowRow(horizontalArrangement = Arrangement.spacedBy(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
    if (k.paused && k.dishes.any { it.bag == null }) Fact(R.drawable.ic_timer, k.pausedUntilDay?.let { "Advance orders paused until $it" } ?: "Advance orders paused")
    k.offers.forEach { OfferLabel(if (all) "${it.label} ${it.until}" else it.label) }
    k.distanceKm?.let { Fact(R.drawable.ic_location_on, "$it km", "$it km away") }
    if (!k.offersDelivery || all) Fact(R.drawable.ic_shopping_bag, "Pickup", "Pickup around ${k.area}")
    if (k.offersDelivery) Fact(R.drawable.ic_two_wheeler, if (k.deliveryFeePence == 0) "Free delivery" else "Delivery ${pounds(k.deliveryFeePence)}", "Delivery for ${pounds(k.deliveryFeePence)}")
    if (k.minimumOrderPence > 0 && k.dishes.any { it.bag == null })
        Fact(R.drawable.ic_payments, "Order ahead · ${pounds(k.minimumOrderPence)} minimum")
    if (all) {
        Fact(R.drawable.ic_calendar_month, k.days, "Open ${k.days}")
        Fact(R.drawable.ic_schedule, "${k.openFrom} to ${k.openTo}")
        Fact(R.drawable.ic_timer, "${k.noticeHours} h ahead", "Order ${k.noticeHours} hours ahead")
        if ("cash" in k.accepts) Fact(R.drawable.ic_payments, "Cash", "Takes cash")
        if ("card" in k.accepts) Fact(R.drawable.ic_credit_card, "Card", "Takes card in person")
    }
}

/** Allergens always keep their words: a picture alone could be misread. */
@Composable fun AllergenLine(answers: Map<String, String>, detail: String) = Row(Modifier.padding(vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
    Icon(painterResource(R.drawable.ic_warning), null, Modifier.size(20.dp)); Text(allergenSummary(answers, detail), fontWeight = FontWeight.Medium)
}

@Composable fun Problem(message: String?, onClose: () -> Unit) {
    if (message != null) AlertDialog(onClose, { TextButton(onClose) { Text("OK") } }, title = { Text("That didn't work") }, text = { Text(message) })
}

/** The shape of a button as wide as the screen. */
val wide = RoundedCornerShape(16.dp)

/** Runs [work] once per tap, shows progress, and explains a failure. [amount] stands at the end of the button. */
@Composable fun Act(label: String, modifier: Modifier = Modifier, enabled: Boolean = true, quiet: Boolean = false, amount: String? = null, work: suspend () -> Unit) {
    val scope = rememberCoroutineScope()
    val touch = LocalHapticFeedback.current
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    val press: () -> Unit = {
        // A second tap can land before the button greys out.
        if (!busy) {
            busy = true
            scope.launch { try { work(); touch.performHapticFeedback(HapticFeedbackType.Confirm) } catch (e: ApiException) { touch.performHapticFeedback(HapticFeedbackType.Reject); problem = e.message } finally { busy = false } }
        }
    }
    val content: @Composable RowScope.() -> Unit = { if (busy) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp) else { Text(label, if (amount == null) Modifier else Modifier.weight(1f)); amount?.let { Text(it, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold) } } }
    val sized = modifier.fillMaxWidth().heightIn(min = 48.dp)
    if (quiet) OutlinedButton(press, sized, enabled && !busy, wide) { content() } else Button(press, sized, enabled && !busy, wide) { content() }
    Problem(problem) { problem = null }
}

/** A list item as wide as the screen, past the page's side space. */
fun Modifier.edgeToEdge() = layout { item, space ->
    val side = 20.dp.roundToPx()
    val placed = item.measure(space.copy(minWidth = space.maxWidth + 2 * side, maxWidth = space.maxWidth + 2 * side))
    layout(space.maxWidth, placed.height) { placed.place(-side, 0) }
}

/** A round button that stays readable on top of a picture or a panel. */
@Composable fun RoundButton(@DrawableRes icon: Int, meaning: String, tint: Color = MaterialTheme.colorScheme.onSurface, onClick: () -> Unit) =
    IconButton(onClick, Modifier.size(48.dp), colors = IconButtonDefaults.iconButtonColors(MaterialTheme.colorScheme.surfaceContainer, tint)) { Icon(painterResource(icon), meaning) }

@Composable fun Waiting() = Column(Modifier.fillMaxWidth().padding(48.dp), horizontalAlignment = Alignment.CenterHorizontally) { CircularProgressIndicator() }
