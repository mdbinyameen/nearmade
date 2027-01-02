import SafariServices
import SwiftUI

extension Color {
    // SwiftUI resolves colours on background threads, so none of this may belong to the main actor.
    nonisolated static func adaptive(_ light: UInt32, _ dark: UInt32) -> Color {
        @Sendable func rgb(_ hex: UInt32) -> UIColor { UIColor(red: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1) }
        return Color(uiColor: UIColor { @Sendable in $0.userInterfaceStyle == .dark ? rgb(dark) : rgb(light) })
    }
    static let detail = adaptive(0x604851, 0xE2C9D3)
    static let beetroot = adaptive(0x8A1446, 0xF5A3C0)
    static let onBeetroot = adaptive(0xFFFFFF, 0x4A0522)
    static let turmeric = adaptive(0xFFC42E, 0x5A3F00)
    static let onTurmeric = adaptive(0x2B0F1C, 0xFFE08A)
    static let peach = adaptive(0xFFF1E9, 0x1E0F16)
    static let deepPeach = adaptive(0xFFDFCC, 0x432A35)
    static let card = adaptive(0xFFFFFF, 0x2A1720)
}

extension Font {
    /// Headings only. Body text keeps the phone's own font.
    static func heading(_ size: CGFloat, _ style: TextStyle) -> Font { .custom("BricolageGrotesque-96ptExtraBold_ExtraBold", size: size, relativeTo: style) }
}

struct SafariView: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController { SFSafariViewController(url: url) }
    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}

struct PaymentLink: Identifiable {
    let id: String, url: URL
    init?(_ order: Order) {
        guard let link = order.paymentUrl.flatMap(URL.init(string:)) else { return nil }
        id = order.id; url = link
    }
}

extension View {
    /// The peach page behind a list or form.
    func onPeach() -> some View { scrollContentBackground(.hidden).background(Color.peach) }
    /// The one main button of a screen.
    func mainButton() -> some View { buttonStyle(.borderedProminent).buttonBorderShape(.roundedRectangle(radius: 16)).controlSize(.large).foregroundStyle(Color.onBeetroot).tint(.beetroot) }
    func failure(_ message: Binding<String?>) -> some View {
        alert("That didn't work", isPresented: Binding(get: { message.wrappedValue != nil }, set: { if !$0 { message.wrappedValue = nil } })) {
            Button("OK") {}
        } message: { Text(message.wrappedValue ?? "") }
    }
}

struct ActionButton: View {
    let title: String
    var role: ButtonRole?
    @Binding var problem: String?
    let work: () async throws -> Void
    @State private var busy = false
    @State private var done = 0
    @State private var failed = 0

    var body: some View {
        Button(role: role) {
            // A second tap can land before the button greys out.
            guard !busy else { return }
            busy = true
            Task {
                do { try await work(); done += 1 } catch is CancellationError {} catch { failed += 1; problem = error.localizedDescription }
                busy = false
            }
        } label: { if busy { ProgressView().frame(maxWidth: .infinity) } else { Text(title).frame(maxWidth: .infinity) } }
        .sensoryFeedback(.success, trigger: done).sensoryFeedback(.error, trigger: failed)
        .disabled(busy)
    }
}
