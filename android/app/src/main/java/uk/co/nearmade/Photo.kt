package uk.co.nearmade

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Paint
import android.net.Uri
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.ImageOnly
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.core.graphics.createBitmap
import androidx.core.graphics.scale
import androidx.core.net.toUri
import coil3.compose.AsyncImage
import coil3.imageLoader
import coil3.request.CachePolicy
import coil3.request.crossfade
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.request.allowHardware
import coil3.toBitmap
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.segmentation.subject.SubjectSegmentation
import com.google.mlkit.vision.segmentation.subject.SubjectSegmenterOptions
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The darkest and brightest useful levels, and how far to stretch them. Capped, so food never looks unlike itself. */
fun lightFix(brightness: IntArray): Pair<Float, Float> {
    val sorted = brightness.sorted()
    val low = sorted[sorted.size / 100].coerceAtMost(40).toFloat()
    val high = sorted[sorted.size * 99 / 100].toFloat()
    val gain = (250f / (high - low).coerceAtLeast(1f)).coerceIn(1f, 1.5f)
    return gain to -low * gain
}

/** Improves light, colour and background on the phone. It never redraws the food, so buyers see what was really cooked. */
object PhotoPolish {
    data class Versions(val plain: ByteArray, val better: ByteArray)

    suspend fun versions(context: Context, uri: Uri): Versions {
        // Coil turns the photo upright and shrinks it. Saving the pixels again leaves location and other hidden details behind.
        val request = ImageRequest.Builder(context).data(uri).size(1280).allowHardware(false).build()
        val loaded = (context.imageLoader.execute(request) as? SuccessResult)?.image?.toBitmap() ?: throw ApiException("That photo couldn't be read. Try another one.")
        return withContext(Dispatchers.Default) {
            val fit = minOf(1f, 1280f / maxOf(loaded.width, loaded.height))
            val plain = if (fit < 1f) loaded.scale((loaded.width * fit).toInt(), (loaded.height * fit).toInt()) else loaded
            Versions(plain.jpeg(), better(plain).jpeg())
        }
    }

    private fun Bitmap.jpeg() = ByteArrayOutputStream().also { compress(Bitmap.CompressFormat.JPEG, 82, it) }.toByteArray()
    private fun Bitmap.pixels() = IntArray(width * height).also { getPixels(it, 0, width, 0, 0, width, height) }

    private fun better(plain: Bitmap): Bitmap {
        val levels = plain.scale(64, 64).pixels().map { ((it shr 16 and 255) * 54 + (it shr 8 and 255) * 183 + (it and 255) * 19) shr 8 }.toIntArray()
        val (gain, offset) = lightFix(levels)
        val light = ColorMatrix(floatArrayOf(gain, 0f, 0f, 0f, offset, 0f, gain, 0f, 0f, offset, 0f, 0f, gain, 0f, offset, 0f, 0f, 0f, 1f, 0f))
        light.postConcat(ColorMatrix().apply { setSaturation(1.1f) })
        val lit = createBitmap(plain.width, plain.height)
        Canvas(lit).drawBitmap(plain, 0f, 0f, Paint(Paint.FILTER_BITMAP_FLAG).apply { colorFilter = ColorMatrixColorFilter(light) })
        val mask = subject(plain) ?: return lit
        val soft = lit.scale(lit.width / 4, lit.height / 4).let { it.scale(it.width / 3, it.height / 3) }.scale(lit.width / 4, lit.height / 4).scale(lit.width, lit.height).pixels()
        val sharp = lit.pixels()
        for (i in sharp.indices) {
            val keep = mask[i]
            fun mix(shift: Int) = ((sharp[i] shr shift and 255) * keep + (soft[i] shr shift and 255) * (1 - keep)).toInt() shl shift
            sharp[i] = (255 shl 24) or mix(16) or mix(8) or mix(0)
        }
        return createBitmap(plain.width, plain.height).apply { setPixels(sharp, 0, width, 0, 0, width, height) }
    }

    /** How sure Google's on-device model is that each pixel is the subject. Null without a clear subject, or before the model has downloaded. */
    private fun subject(image: Bitmap): FloatArray? = try {
        SubjectSegmentation.getClient(SubjectSegmenterOptions.Builder().enableForegroundConfidenceMask().build()).use { finder ->
            val mask = Tasks.await(finder.process(InputImage.fromBitmap(image, 0)), 8, TimeUnit.SECONDS).foregroundConfidenceMask
            mask?.let { FloatArray(image.width * image.height).also(it::get) }?.takeIf { found -> found.any { it > .5f } }
        }
    } catch (e: Exception) { android.util.Log.i("PhotoPolish", "Background left as it is", e); null }
}

/** The seller's own photo, or a drawing of the food type until they add one. */
@Composable fun FoodPicture(url: String?, modifier: Modifier = Modifier, type: String? = null, corner: Dp = 20.dp) = Box(
    modifier.clip(RoundedCornerShape(corner)).background(MaterialTheme.colorScheme.secondaryContainer).clearAndSetSemantics {}, Alignment.Center,
) {
    var failed by remember(url) { mutableStateOf(false) }
    if (url != null && !failed) {
        val context = LocalContext.current
        // AsyncImage uses the measured box to downsample. Reuse the same thumbnail across screens.
        val request = remember(context, url) {
            ImageRequest.Builder(context).data(url).memoryCachePolicy(CachePolicy.ENABLED)
                .diskCachePolicy(CachePolicy.ENABLED).crossfade(150).build()
        }
        AsyncImage(request, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop, onError = { failed = true })
    } else Image(painterResource(foodTypes.find { it.first == type }?.second ?: R.drawable.food_meals), null, Modifier.fillMaxSize().padding(6.dp))
}

fun ByteArray.base64(): String = Base64.encodeToString(this, Base64.NO_WRAP)

@Composable fun PhotoField(title: String, current: String?, jpeg: ByteArray?, polish: Boolean = true, onChange: (ByteArray) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var versions by remember { mutableStateOf<PhotoPolish.Versions?>(null) }
    var improve by rememberSaveable { mutableStateOf(polish) }
    var working by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    // Kept as text, because Android may close the app while the camera is open.
    var taking by rememberSaveable { mutableStateOf("") }
    val use: (Uri) -> Unit = { uri ->
        working = true
        scope.launch {
            try { PhotoPolish.versions(context, uri).let { versions = it; onChange(if (improve) it.better else it.plain) } }
            catch (e: ApiException) { problem = e.message } finally { working = false }
        }
    }
    val choose = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { it?.let(use) }
    val take = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { taken -> if (taken) use(taking.toUri()) }
    Heading(title)
    if (jpeg != null) AsyncImage(jpeg, "Your photo", Modifier.fillMaxWidth().height(220.dp).clip(RoundedCornerShape(12.dp)), contentScale = ContentScale.Crop)
    else if (current != null) FoodPicture(current, Modifier.fillMaxWidth().height(220.dp))
    if (working) Quiet(if (polish) "Improving your photo" else "Getting your photo ready")
    versions?.takeIf { polish }?.let { made ->
        Toggle("Improve light and background", improve) { improve = it; onChange(if (it) made.better else made.plain) }
        Quiet("Only the light, colour and background change. The food stays as you cooked it.")
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedButton({
            val file = File(context.cacheDir, "photos").apply { mkdirs() }.resolve("camera.jpg")
            taking = FileProvider.getUriForFile(context, "${context.packageName}.photos", file).toString()
            try { take.launch(taking.toUri()) } catch (e: android.content.ActivityNotFoundException) { problem = "This phone has no camera app. Choose a photo instead." }
        }, enabled = !working) { Text("Take a photo") }
        OutlinedButton({ choose.launch(PickVisualMediaRequest(ImageOnly)) }, enabled = !working) { Text("Choose a photo") }
    }
    Problem(problem) { problem = null }
}
