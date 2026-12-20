import { apiRequest } from './authService.js'

const send = (method) => (path, body) =>
  apiRequest(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) })
const post = send('POST')
const put = send('PUT')

// Students
export const getDepartures = () => apiRequest('/api/v1/travel/departures')
export const bookSeats = (body) => post('/api/v1/travel/bookings', body)
export const getMyTickets = () => apiRequest('/api/v1/travel/bookings')
export const cancelTicket = (id) => post(`/api/v1/travel/bookings/${id}/cancel`)
export const getPrivateRoutes = () => apiRequest('/api/v1/travel/private-routes')
export const checkPrivateCar = (routeId, departsAt) =>
  apiRequest(`/api/v1/travel/private-routes/${routeId}/check?departs_at=${encodeURIComponent(departsAt)}`)
export const bookPrivateCar = (body) => post('/api/v1/travel/private-bookings', body)
export const getAdminPrivateRoutes = () => apiRequest('/api/v1/admin/travel/private-routes')
export const saveAdminPrivateRoute = (id, body) => (id ? put(`/api/v1/admin/travel/private-routes/${id}`, body)
  : post('/api/v1/admin/travel/private-routes', body))
export const getAdminPrivateCars = () => apiRequest('/api/v1/admin/travel/private-cars')
export const addAdminPrivateCar = (vehicleId) => post('/api/v1/admin/travel/private-cars', { vehicle_id: vehicleId })
export const setAdminPrivateCar = (id, isActive) => put(`/api/v1/admin/travel/private-cars/${id}`, { is_active: isActive })
export const postQuote = (body) => post('/api/v1/travel/quote', body)
export const changeTicketPickup = (id, body) => put(`/api/v1/travel/bookings/${id}/pickup`, body)
export const startTicketCard = (id, email) => post(`/api/v1/travel/bookings/${id}/card`, { customer_email: email })
export const verifyTicketCard = (id) => post(`/api/v1/travel/bookings/${id}/card/verify`)

// Travel desk (staff)
export const adminDepartures = (includePast = false) =>
  apiRequest(`/api/v1/admin/travel/departures${includePast ? '?include_past=true' : ''}`)
export const createDeparture = (body) => post('/api/v1/admin/travel/departures', body)
export const getTravelOptions = () => apiRequest('/api/v1/admin/travel/options')
export const setTravelOptions = (body) => put('/api/v1/admin/travel/options', body)
export const updateDeparture = (id, body) => put(`/api/v1/admin/travel/departures/${id}`, body)
export const setDepartureStatus = (id, status) => post(`/api/v1/admin/travel/departures/${id}/status`, { status })
export const getManifest = (id) => apiRequest(`/api/v1/admin/travel/departures/${id}/manifest`)
export const recordTravelPayment = (bookingId, body) => post(`/api/v1/admin/travel/bookings/${bookingId}/payments`, body)
export const markTravelRefundPaid = (bookingId, reference) =>
  post(`/api/v1/admin/travel/bookings/${bookingId}/refund-paid`, { reference })
export const adminCheckIn = (id, code) => post(`/api/v1/admin/travel/departures/${id}/check-in`, { code })
export const messageTravellers = (id, message) => post(`/api/v1/admin/travel/departures/${id}/message`, { message })
export const getTravelReport = (query) => apiRequest(`/api/v1/admin/travel/report?${query}`)

// Bus drivers
export const getMyBusTrips = () => apiRequest('/api/v1/driver/travel')
export const driverCheckIn = (id, code) => post(`/api/v1/driver/travel/${id}/check-in`, { code })
export const driverTripStatus = (id, status) => post(`/api/v1/driver/travel/${id}/status`, { status })
export const driverOnMyWay = (bookingId) => post(`/api/v1/driver/travel/bookings/${bookingId}/on-my-way`)

// Safety: family link and live bus
export const shareBusTrip = (id) => post(`/api/v1/travel/bookings/${id}/share`)
export const stopSharingBusTrip = (id) => apiRequest(`/api/v1/travel/bookings/${id}/share`, { method: 'DELETE' })
export const getSharedBus = (token) => apiRequest(`/api/v1/travel/share/${encodeURIComponent(token)}`)
