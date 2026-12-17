defmodule KogasaFrontendWeb.MembershipController do
  use KogasaFrontendWeb, :controller
  alias KogasaFrontend.{Billing, SteamSession}
  plug KogasaFrontendWeb.Plugs.MembershipAccess
  plug :authenticate

  defp authenticate(conn, _) do
    conn =
      conn
      |> put_resp_header("cache-control", "private, no-store")
      |> put_resp_header("referrer-policy", "no-referrer")

    case SteamSession.steamid(get_session(conn)) do
      nil when conn.method == "GET" and conn.query_string == "login=cancelled" ->
        conn |> redirect(to: "/") |> halt()

      nil ->
        conn |> redirect(to: "/stats/login.php?return=%2Fdonate") |> halt()

      id ->
        assign(conn, :steam, id)
    end
  end

  defp steam_avatar(id) do
    profiles = KogasaFrontend.Chat.SteamProfiles.fetch_many([id])

    case get_in(profiles, [id, "avatarfull"]) do
      "https://" <> _ = url -> url
      "/stats/cache/" <> _ = url -> url
      _ -> nil
    end
  rescue
    _ -> nil
  catch
    :exit, _ -> nil
  end

  def index(conn, params) do
    id = conn.assigns.steam

    case Billing.member(id, "view") do
      {:ok, m} ->
        conn
        |> put_root_layout(false)
        |> render(:index,
          page_title: "Support Kogasatopia",
          member: m,
          steam_avatar: steam_avatar(id),
          returned: params["checkout"] == "complete"
        )

      _ ->
        unavailable(conn)
    end
  end

  def checkout(conn, %{"sku" => sku}) when sku in ~w(loodie daniel nigel small large),
    do: go(conn, "buy", %{sku: sku})

  def checkout(conn, _), do: send_resp(conn, 400, "Unknown plan")
  def cancel(conn, _), do: go(conn, "cancel", %{})
  def portal(conn, _), do: go(conn, "portal", %{})

  def admin(conn, %{"target" => target, "action" => op}) when op in ~w(refresh suspend restore) do
    with {:ok, %{"admin" => true}} <- Billing.member(conn.assigns.steam, "view"),
         {:ok, _} <- Billing.member(target, op, %{actor: conn.assigns.steam}) do
      redirect(conn, to: "/donate")
    else
      _ -> send_resp(conn, 403, "Membership action denied")
    end
  end

  def admin(conn, _), do: send_resp(conn, 400, "Invalid action")

  defp go(conn, op, opts) do
    with {:ok, %{"url" => url}} when is_binary(url) <-
           Billing.member(conn.assigns.steam, op, opts),
         true <-
           String.starts_with?(url, [
             "https://checkout.stripe.com/",
             "https://billing.stripe.com/"
           ]) do
      conn |> put_status(303) |> redirect(external: url)
    else
      _ -> unavailable(conn)
    end
  end

  defp unavailable(conn),
    do: send_resp(conn, 503, "Billing is unavailable. Check your membership before retrying.")
end
