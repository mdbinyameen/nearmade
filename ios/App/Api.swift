import Foundation
import Observation
import Security

nonisolated struct Point: Codable, Hashable, Sendable { var lat: Double; var lng: Double }

nonisolated enum Allergens {
    static let names = ["celery", "gluten", "crustaceans", "eggs", "fish", "lupin", "milk", "molluscs", "mustard", "nuts", "peanuts", "sesame", "soya", "sulphites"]

    /// Unanswered allergens are listed as unknown. They must never read as "free from".
    static func summary(_ answers: [String: String], detail: String) -> String {
        let contains = names.filter { answers[$0] == "contains" }
        let may = names.filter { answers[$0] == "may_contain" }
        let unknown = names.filter { !["contains", "may_contain", "does_not_contain"].contains(answers[$0]) }
        var parts: [String] = []
        if !contains.isEmpty { parts.append("Contains \(contains.joined(separator: ", ")).") }
        else if unknown.isEmpty && may.isEmpty { parts.append("Seller lists none of the 14 allergens.") }
        if !unknown.isEmpty { parts.append("Not known: \(unknown.joined(separator: ", ")).") }
        if !may.isEmpty { parts.append("May contain \(may.joined(separator: ", ")).") }
        if !detail.isEmpty { parts.append(detail) }
        return parts.joined(separator: " ")
    }
}

nonisolated enum FoodType: String, CaseIterable, Identifiable {
    case meals, bakery, cakes, chaat, party
    var id: Self { self }
    var label: String { switch self { case .meals: "Meals"; case .bakery: "Bakery"; case .cakes: "Cakes and pastries"; case .chaat: "Chaat and snacks"; case .party: "Party orders" } }
    /// The drawing in the asset catalogue.
    var picture: String { "food-\(rawValue)" }
    var short: String { String(label.prefix { $0 != " " }) }
}

nonisolated enum Diet { static let names = ["vegetarian", "vegan", "halal"] }

/// A draft the seller checks. It never contains allergen answers.
nonisolated struct Listing: Codable, Sendable {
    struct Check: Codable, Sendable { var allergen: String, reason: String }
    var name: String, description: String, ingredients: String, category: String, diets: [String], pricePence: Int?, portionsPerDay: Int?
    var allergensToCheck: [Check], questions: [String]
}
nonisolated struct ListingList: Codable, Sendable { var dishes: [Listing] }
extension [Listing] {
    /// Dishes whose name has every word typed so far. None once the name is complete.
    nonisolated func matching(_ typed: String) -> [Listing] {
        let name = typed.trimmingCharacters(in: .whitespaces).lowercased()
        guard name.count >= 2, !contains(where: { $0.name.lowercased() == name }) else { return [] }
        let words = name.split(separator: " ")
        return Array(filter { dish in words.allSatisfy { dish.name.lowercased().contains($0) } }.prefix(4))
    }
}

/// Food that is ready to collect today.
nonisolated struct Bag: Codable, Hashable, Sendable {
    var from: String, until: String, usualPence: Int, left: Int
    var times: String { "\(Order.clock(from)) to \(Order.clock(until))" }
}

nonisolated struct Dish: Codable, Identifiable, Hashable, Sendable {
    var id: String, name: String, description: String, pricePence: Int, ingredients: String
    var allergens: [String: String], allergenDetail: String, portionsPerDay: Int, active: Bool
    var photoUrl: URL?, smallPhotoUrl: URL?, category: String, diets: [String], bag: Bag? = nil
    var soldOutToday: Bool? = nil, availableFromDay: String? = nil
    var most: Int { bag?.left ?? portionsPerDay }
    var dietText: String { diets.filter { !($0 == "vegetarian" && diets.contains("vegan")) }.joined(separator: ", ").capitalizedFirst }
}

nonisolated struct Review: Codable, Hashable, Sendable { var rating: Int; var comment: String }

nonisolated struct Kitchen: Codable, Identifiable, Hashable, Sendable {
    var id: String, name: String, about: String, cuisine: String, area: String
    var approximateLocation: Point, distanceKm: Double?
    var openDays: [Int], openFrom: String, openTo: String, noticeHours: Int
    var offersDelivery: Bool, deliveryRadiusKm: Double, deliveryFeePence: Int, minimumOrderPence: Int
    var accepts: [String], payInPersonUpToPence: Int
    var documentsProvided: Bool, rating: Double?, reviewCount: Int, following: Bool, paused: Bool? = nil, hygieneRating: String? = nil
    var dishes: [Dish], reviews: [Review]?, photoUrl: URL?, smallPhotoUrl: URL?
    var offers: [Offer]? = nil, stampCard: StampCard? = nil
    // Only sent to the kitchen's owner.
    var sellerOffers: [SellerOffer]? = nil, inviteCode: String? = nil
    var status: String?, address: String?, postcode: String?, orderCount: Int?, salesPence: Int?, followerCount: Int?, freeOrdersLeft: Int?, owedPence: Int?, owedLimitPence: Int?
    var pausedUntilDay: String? = nil
    var documentsExpire: String? = nil, registeredName: String? = nil, waitingFor: [String]? = nil, documents: [String]? = nil
    var testMode: Bool?, onlinePaymentsReady: Bool?, commissionCardSaved: Bool?, commissionOverdue: Bool?, invoices: [Invoice]?
    var renewDocuments: Bool { documentsExpire.map { $0 <= Date.now.addingTimeInterval(30 * 86400).formatted(.iso8601.year().month().day()) } ?? false }
}

nonisolated struct Invoice: Codable, Hashable, Sendable {
    var month: String, pence: Int, status: String, chargeAt: Double
    var monthName: String { Int(month.suffix(2)).map { Calendar(identifier: .gregorian).standaloneMonthSymbols[$0 - 1] } ?? month }
    var chargeDate: Date { Date(timeIntervalSince1970: chargeAt / 1000) }
}
nonisolated struct Link: Codable, Sendable { var url: URL }

nonisolated struct Order: Codable, Identifiable, Hashable, Sendable {
    struct Item: Codable, Hashable, Sendable { var dishId: String, name: String, quantity: Int, pricePence: Int, allergens: [String: String], allergenDetail: String }
    struct Pickup: Codable, Hashable, Sendable { var address: String, lat: Double, lng: Double }
    struct Courier: Codable, Hashable, Sendable { var lat: Double, lng: Double, updatedAt: String }
    var id: String, kitchenId: String, kitchenName: String, status: String, payment: String, payWith: String, pin: String?, fulfilment: String, dueAt: String
    var items: [Item], subtotalPence: Int, deliveryFeePence: Int, totalPence: Int
    var note: String?, allergyNote: String?, reason: String?, paymentUrl: String?, pickup: Pickup?, courier: Courier?
    var buyerName: String?, deliveryAddress: String?, reviewed: Bool, kitchenPhotoUrl: URL?, answerBy: String?, collectFrom: String?
    var discountPence: Int? = nil, discountLabel: String? = nil

    var due: Date { Self.date(dueAt) ?? .distantPast }
    /// Such as "Fri 14:30". Nil once the kitchen has answered.
    var answerTime: String? { answerBy.flatMap(Self.date)?.formatted(.dateTime.weekday().hour().minute()) }
    /// Such as "Fri 1 Jan at 14:30", or a range for food that is ready now.
    var time: String {
        guard let from = collectFrom.flatMap(Self.date) else { return Self.long(due) }
        return "\(Self.long(from)) to \(Self.clock(dueAt))"
    }
    private static func long(_ date: Date) -> String { date.formatted(Date.FormatStyle(timeZone: uk).weekday().day().month().hour().minute()) }
    /// UK time such as "18:00", whatever clock the phone uses. The server reads this format too.
    static func clock(_ iso: String) -> String {
        date(iso)?.formatted(Date.VerbatimFormatStyle(format: "\(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)):\(minute: .twoDigits)", timeZone: uk, calendar: Calendar(identifier: .gregorian))) ?? ""
    }
    private static let uk = TimeZone(identifier: "Europe/London")!
    private static func date(_ iso: String) -> Date? { try? Date(iso, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) }
    var paidInPerson: String? { ["cash": "in cash", "card": "by card"][payWith] }
    var isOpen: Bool { !["completed", "rejected", "cancelled"].contains(status) }
    /// How far along the order is, 0 to 1.
    var progress: Double {
        ["placed": 0.1, "accepted": 0.25, "cooking": 0.5, "ready": 0.8, "out_for_delivery": 0.9, "completed": 1][status] ?? 0
    }
    var statusText: String {
        switch status {
        case "awaiting_payment": payWith == "online" ? "Waiting for payment" : "Waiting for you to confirm"
        case "placed": "Waiting for the kitchen"
        case "accepted": "Accepted"
        case "cooking": "Cooking"
        case "ready": fulfilment == "pickup" ? "Ready to collect" : "Packed"
        case "out_for_delivery": "On its way"
        case "completed": "Completed"
        case "rejected": "Declined"
        default: "Cancelled"
        }
    }
    var nextStatus: (value: String, label: String)? {
        switch status {
        case "accepted": ("cooking", "Start cooking")
        case "cooking": ("ready", "Mark as ready")
        case "ready": fulfilment == "pickup" ? ("completed", "Mark as collected") : ("out_for_delivery", "Start delivery")
        case "out_for_delivery": ("completed", "Mark as delivered")
        default: nil
        }
    }
}

nonisolated struct Update: Codable, Identifiable, Hashable, Sendable {
    var id: String, state: String, title: String, label: String, opens: String?
    var orderId: String?, dueAt: String?, amountPence: Int?, payWith: String?, at: Double
}

nonisolated struct KitchenList: Codable, Sendable { var kitchens: [Kitchen]; var nextOffset: Int? }
nonisolated struct OrderList: Codable, Sendable { var orders: [Order] }
nonisolated struct UpdateList: Codable, Sendable { var updates: [Update] }
nonisolated struct Done: Codable, Sendable { init() {}; init(from decoder: any Decoder) {} }

nonisolated struct ApiError: LocalizedError { var message: String; var status: Int? = nil; var errorDescription: String? { message } }

extension String { nonisolated var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() } }

nonisolated func pounds(_ pence: Int) -> String { (Decimal(pence) / 100).formatted(.currency(code: "GBP")) }

@Observable final class Session {
    static let shared = Session()
    private(set) var token: String? = Keychain.read()
    var signedIn: Bool { token != nil }
    /// The tab on screen.
    var tab = "nearby"
    var openInbox = false
    private(set) var updates: [Update]?
    func loadUpdates() async throws {
        let current = token
        let list: UpdateList = try await call("get_updates")
        if current == token { updates = list.updates }
    }

    static var base: URL { URL(string: Bundle.main.object(forInfoDictionaryKey: "NearmadeApiURL") as! String)! }
    static func deviceToken(_ bytes: Data) -> String { "apns:" + bytes.map { String(format: "%02x", $0) }.joined() }
    private var device: String? { UserDefaults.standard.string(forKey: "apnsDevice") }
    func registerDevice(_ bytes: Data) async throws {
        guard signedIn else { return }
        let value = Self.deviceToken(bytes)
        UserDefaults.standard.set(value, forKey: "apnsDevice")
        let _: Done = try await send("auth/device", ["device": value])
    }
    func endSession(everywhere: Bool) async throws {
        let current = token
        if everywhere { try await run("revoke_sessions") }
        else {
            // Still let someone sign out on this phone offline.
            let _: Done? = try? await send("auth/sign-out", device.map { ["device": $0] } ?? [:])
        }
        if current == token { signOut() }
    }
    private struct Setup: Decodable { let secret: String }
    func setupMFA(password: String) async throws -> String {
        let setup: Setup = try await send("auth/setup-mfa", ["password": password])
        return setup.secret
    }
    func changeMFA(enable: Bool, password: String, otp: String) async throws {
        let _: Done = try await send(enable ? "auth/enable-mfa" : "auth/disable-mfa", enable ? ["otp": otp] : ["password": password, "otp": otp])
    }

    private struct Token: Codable { var token: String }

    func signIn(email: String, password: String, name: String?, otp: String? = nil) async throws {
        let body = ["email": email, "password": password, "name": name, "otp": otp].compactMapValues { $0 }
        let result: Token = try await send(name == nil ? "auth/sign-in" : "auth/sign-up", body)
        Keychain.write(result.token)
        token = result.token
    }
    func forgotPassword(email: String) async throws { let _: Done = try await send("auth/forgot", ["email": email]) }
    private func signOut() { Keychain.write(nil); token = nil; updates = nil }
    func deleteAccount(email: String, password: String, otp: String) async throws {
        let _: Done = try await send("auth/delete-account", ["email": email, "password": password, "otp": otp.isEmpty ? nil : otp].compactMapValues { $0 })
        signOut()
    }

    func call<T: Decodable>(_ action: String, _ input: [String: Any] = [:]) async throws -> T { try await send("api/\(action)", input) }
    func run(_ action: String, _ input: [String: Any] = [:]) async throws { let _: Done = try await call(action, input) }

    private func send<T: Decodable>(_ path: String, _ body: [String: Any]) async throws -> T {
        let current = token
        var request = URLRequest(url: Self.base.appending(path: path))
        request.httpMethod = "POST"
        request.timeoutInterval = path.hasPrefix("api/draft_") || path == "api/read_bill" ? 100 : 20
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let token, path.hasPrefix("api/") || path.hasSuffix("-mfa") || path == "auth/device" || path == "auth/sign-out" { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response): (Data, URLResponse)
        do { (data, response) = try await URLSession.shared.data(for: request) }
        catch let error as URLError where error.code != .cancelled { throw ApiError(message: "Can't reach Nearmade. Check your connection and try again.") }
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            if (response as? HTTPURLResponse)?.statusCode == 401, current == token, path.hasPrefix("api/") || path == "auth/sign-out" { signOut() }
            throw ApiError(message: (try? JSONDecoder().decode([String: String].self, from: data))?["error"] ?? "Something went wrong. Try again.", status: (response as? HTTPURLResponse)?.statusCode)
        }
        return try JSONDecoder().decode(T.self, from: data)
    }
}

private enum Keychain {
    static let query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "nearmade", kSecAttrAccount: "session"]
    static func read() -> String? {
        var item: CFTypeRef?
        SecItemCopyMatching(query.merging([kSecReturnData: true]) { $1 } as CFDictionary, &item)
        return (item as? Data).flatMap { String(data: $0, encoding: .utf8) }
    }
    static func write(_ value: String?) {
        SecItemDelete(query as CFDictionary)
        guard let value else { return }
        SecItemAdd(query.merging([kSecValueData: Data(value.utf8), kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 } as CFDictionary, nil)
    }
}

nonisolated enum UKDay {
    static let zone = TimeZone(identifier: "Europe/London")!
    static var calendar: Calendar {
        var uk = Calendar(identifier: .gregorian)
        uk.timeZone = zone
        return uk
    }
    static func start(_ offset: Int, from now: Date = .now) -> Date {
        calendar.date(byAdding: .day, value: offset, to: calendar.startOfDay(for: now))!
    }
    static func key(_ date: Date) -> String {
        date.formatted(Date.ISO8601FormatStyle(timeZone: zone).year().month().day())
    }
    static func label(_ date: Date) -> String {
        date.formatted(Date.FormatStyle(timeZone: zone).weekday().day().month())
    }
}
