import SwiftUI

/// Food from one kitchen, because each order goes to one kitchen.
@Observable final class Basket {
    static let shared = Basket()
    private struct Saved: Codable { var kitchen: Kitchen, counts: [String: Int] }

    private(set) var preferredDay: Date?
    private(set) var kitchen: Kitchen?
    private(set) var counts: [String: Int] = [:]

    init(saved: Data? = UserDefaults.standard.data(forKey: "basket")) {
        // A basket saved by an older version of the app may not be readable, and is then dropped.
        guard let saved, let old = try? JSONDecoder().decode(Saved.self, from: saved) else { return }
        kitchen = old.kitchen; counts = old.counts
    }

    var isEmpty: Bool { counts.isEmpty }
    var preordersPaused: Bool { kitchen?.paused == true && collect == nil }
    var size: Int { counts.values.reduce(0, +) }
    var dishes: [Dish] { kitchen?.dishes.filter { counts[$0.id] != nil } ?? [] }
    var subtotalPence: Int { dishes.reduce(0) { $0 + $1.pricePence * counts[$1.id]! } }

    func count(_ dishId: String, in kitchenId: String) -> Int { kitchen?.id == kitchenId ? counts[dishId] ?? 0 : 0 }
    /// Each order goes to one kitchen. Ready-now food and food ordered ahead need separate orders.
    func takes(_ dish: Dish, from kitchenId: String) -> Bool { isEmpty || kitchen?.id == kitchenId && dishes.allSatisfy { ($0.bag == nil) == (dish.bag == nil) } }
    /// When ready-now food can be collected. Nil for food ordered ahead.
    var collect: Bag? {
        let bags = dishes.compactMap(\.bag)
        guard var bag = bags.first else { return nil }
        bag.from = bags.map(\.from).max()!; bag.until = bags.map(\.until).min()!
        return bag
    }
    /// Starts a new basket when the dish is from another kitchen.
    func set(_ dishId: String, _ count: Int, from new: Kitchen, preferredDay: Date? = nil) {
        if kitchen?.id != new.id { counts = [:] }
        if counts.isEmpty || preferredDay != nil { self.preferredDay = preferredDay }
        kitchen = new; counts[dishId] = count == 0 ? nil : count
        save()
    }
    /// Takes new prices and drops dishes that have left the menu.
    func update(_ latest: Kitchen) {
        guard kitchen?.id == latest.id else { return }
        kitchen = latest; counts = counts.filter { id, _ in latest.dishes.contains { $0.id == id } }
        save()
    }
    func clear() { kitchen = nil; counts = [:]; save() }
    private func save() {
        if counts.isEmpty { kitchen = nil; preferredDay = nil }
        UserDefaults.standard.set(kitchen.flatMap { try? JSONEncoder().encode(Saved(kitchen: $0, counts: counts)) }, forKey: "basket")
    }
}

extension Kitchen {
    /// The parts of an old order that are still on this menu.
    func again(_ old: Order) -> [String: Int] {
        Dictionary(old.items.filter { item in dishes.contains { $0.id == item.dishId && $0.bag == nil } }.map { ($0.dishId, $0.quantity) }, uniquingKeysWith: +)
    }
}

/// Minus, how many, plus.
struct Amount: View {
    let name: String, count: Int, most: Int
    let change: (Int) -> Void
    var body: some View {
        HStack(spacing: 4) {
            sign(count == 1 ? "trash" : "minus", count == 1 ? "Remove \(name)" : "One less \(name)") { change(count - 1) }
            Text("\(count)").font(.title3.bold().monospacedDigit()).frame(minWidth: 26).accessibilityLabel("\(count) in basket")
            PlusButton(meaning: "One more \(name)") { change(count + 1) }.disabled(count >= most)
        }.background(Color.deepPeach, in: .capsule).sensoryFeedback(.selection, trigger: count)
    }
    private func sign(_ symbol: String, _ meaning: String, _ work: @escaping () -> Void) -> some View {
        Button(action: work) { Image(systemName: symbol).frame(width: 28, height: 28) }.frame(width: 44, height: 44).contentShape(.circle).buttonStyle(.borderless).tint(.primary).accessibilityLabel(meaning)
    }
}

struct PlusButton: View {
    @Environment(\.isEnabled) private var enabled
    let meaning: String, work: () -> Void
    var body: some View {
        Button(action: work) { Image(systemName: "plus").font(.body.bold()).foregroundStyle(Color.onBeetroot).frame(width: 44, height: 44).background(Color.beetroot, in: .circle) }
            .buttonStyle(.borderless).opacity(enabled ? 1 : 0.4).accessibilityLabel(meaning)
    }
}

extension View {
    /// Shows the way to the basket at the bottom of a shopping screen.
    func basketBar() -> some View { modifier(BasketBar()) }
}
private struct BasketBar: ViewModifier {
    @State private var open = false
    private var basket: Basket { .shared }
    func body(content: Content) -> some View {
        content.safeAreaInset(edge: .bottom) {
            if !basket.isEmpty {
                Button { open = true } label: {
                    HStack { Label("View basket (\(basket.size))", systemImage: "basket.fill"); Spacer(); Text(pounds(basket.subtotalPence)).font(.title3.bold()).monospacedDigit() }.frame(maxWidth: .infinity)
                }.mainButton().padding(.horizontal).padding(.vertical, 8)
            }
        }
        .sheet(isPresented: $open) { BasketView() }
    }
}
